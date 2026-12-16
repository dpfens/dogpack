/**
 * Jitter tuner: for each region, find the most dab-to-dab variation (texture)
 * that still averages to the target within an error budget.
 *
 * It is a closed loop around a caller-supplied `evaluate`, which paints the
 * canvas with a given spread scale per region and returns each region's
 * measured aggregate error (e.g. `AggregateReport.regions.p95` from
 * `evaluateAggregate`). All regions are tried together, so each round costs
 * one render, not one per region.
 *
 * `evaluate` should be deterministic in its argument: reuse the same seeds on
 * every call, so the only thing that changes between rounds is the scale.
 * (Mild non-monotonicity from sampling noise is tolerated; the answer is the
 * largest scale that was actually seen to meet the budget.)
 *
 * No dependencies.
 */

export interface TuneOptions {
  regionCount: number;
  /** Paint with `scales[k]` multiplying region k's spread; return per-region error. */
  evaluate(scales: Float64Array): ArrayLike<number> | Promise<ArrayLike<number>>;
  /** Largest acceptable error. Default 0.015 (0.75 of a 0.02 JND). */
  budget?: number;
  /** Bisection rounds after the two bracketing evaluations. Default 8 (scale resolved to ~0.4%). */
  iterations?: number;
  /** Default 0: no jitter, the error floor of the layout itself. */
  minScale?: number;
  /** Default 1. */
  maxScale?: number;
}

export interface TuneResult {
  /** Chosen scale per region. */
  scales: Float64Array;
  /** Error measured at the chosen scale. */
  errors: Float64Array;
  /**
   * 0 where even `minScale` misses the budget (the region's error comes from
   * something other than jitter: too few dabs per kernel, gaps, a bad palette).
   * Its scale is then `minScale`.
   */
  feasible: Uint8Array;
  /** Number of `evaluate` calls made. */
  evaluations: number;
}

export async function tuneRegionScales(options: TuneOptions): Promise<TuneResult> {
  const { regionCount, evaluate } = options;
  const budget = options.budget ?? 0.015;
  const iterations = Math.max(0, Math.floor(options.iterations ?? 8));
  const minScale = options.minScale ?? 0;
  const maxScale = options.maxScale ?? 1;
  if (!(maxScale >= minScale)) throw new RangeError("maxScale must be at least minScale");

  let evaluations = 0;
  const run = async (scales: Float64Array): Promise<Float64Array> => {
    evaluations++;
    const e = await evaluate(scales);
    if (e.length !== regionCount) throw new RangeError("evaluate must return one error per region");
    return Float64Array.from(e as ArrayLike<number>);
  };

  const scales = new Float64Array(regionCount).fill(maxScale);
  const errors = new Float64Array(regionCount);
  const feasible = new Uint8Array(regionCount).fill(1);
  const lo = new Float64Array(regionCount).fill(minScale);
  const hi = new Float64Array(regionCount).fill(maxScale);
  const active = new Uint8Array(regionCount);

  // Everything at full texture: regions that already meet the budget are done.
  const atMax = await run(scales);
  errors.set(atMax);
  let anyActive = false;
  for (let k = 0; k < regionCount; k++) {
    if (!(atMax[k]! <= budget)) {
      active[k] = 1;
      anyActive = true;
    }
  }
  if (!anyActive || maxScale === minScale) {
    for (let k = 0; k < regionCount; k++) feasible[k] = atMax[k]! <= budget ? 1 : 0;
    return { scales, errors, feasible, evaluations };
  }

  // The others: does the floor itself meet the budget?
  const trial = Float64Array.from(scales);
  for (let k = 0; k < regionCount; k++) if (active[k]) trial[k] = minScale;
  const atMin = await run(trial);
  for (let k = 0; k < regionCount; k++) {
    if (!active[k]) continue;
    scales[k] = minScale;
    errors[k] = atMin[k]!;
    if (!(atMin[k]! <= budget)) {
      feasible[k] = 0;
      active[k] = 0;
    }
  }

  // Bisect the rest.
  for (let it = 0; it < iterations; it++) {
    let any = false;
    for (let k = 0; k < regionCount; k++) {
      if (active[k]) {
        trial[k] = 0.5 * (lo[k]! + hi[k]!);
        any = true;
      } else {
        trial[k] = scales[k]!;
      }
    }
    if (!any) break;
    const e = await run(trial);
    for (let k = 0; k < regionCount; k++) {
      if (!active[k]) continue;
      if (e[k]! <= budget) {
        lo[k] = trial[k]!;
        scales[k] = trial[k]!;
        errors[k] = e[k]!;
      } else {
        hi[k] = trial[k]!;
      }
    }
  }
  return { scales, errors, feasible, evaluations };
}