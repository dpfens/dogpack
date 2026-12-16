/**
 * Aggregate evaluator: how close does a painting look to its target once the
 * eye has blurred it?
 *
 * Both images are linear light. The painting and the target are blurred with
 * the same Gaussian (so a region boundary is compared fairly: both sides get
 * the same softening), converted to OKLab, and compared with Euclidean ΔE.
 * 0.02 is one just-noticeable difference.
 *
 * Choosing `sigma`: the dab-colour layout (generative-utilities'
 * `layoutDabColors`) averages with a Gaussian of sigma = radius / 2, truncated
 * at radius. Use the same sigma here and this reports the error the layout
 * promised, now measured on actual pixels, with overlap, anti-aliasing and
 * background gaps included.
 *
 * Only types are imported from the rest of dogpack.
 */
import type { ChannelImage, MultiChannelImage } from "../../interfaces/base.js";

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

/** Anything with dogpack's `BlurStrategy.blur` shape (e.g. `IsotropicBlur`). */
export interface BlurLike {
  blur(input: ChannelImage, sigma: number): Promise<ChannelImage>;
}

export interface AggregateOptions {
  /** Viewing-scale blur, pixels. */
  sigma: number;
  /**
   * Blur implementation. Default: a built-in separable CPU Gaussian, clamped at
   * the image border and truncated at `truncate` sigmas.
   */
  blur?: BlurLike;
  /** Kernel half-width in sigmas for the built-in blur. Default 2 (what the layout uses). */
  truncate?: number;
  /**
   * Pixel labels (row-major, dense in [0, regionCount)) for the per-region
   * statistics.
   */
  labels?: ArrayLike<number>;
  regionCount?: number;
  /**
   * Pixels along the image border to leave out of the statistics (the
   * `deltaE` map still covers them). The blur replicates edge pixels, so
   * high-frequency texture right at the canvas edge reads as biased; ~2 sigma
   * is enough. Default 0.
   */
  border?: number;
}

export interface RegionStats {
  mean: Float64Array;
  p95: Float64Array;
  max: Float64Array;
  /** Pixels per region (border excluded). */
  size: Int32Array;
}

export interface AggregateReport {
  /** ΔEOK between the blurred painting and the blurred target, per pixel. */
  deltaE: ChannelImage;
  mean: number;
  p95: number;
  max: number;
  /** Fraction of pixels above one JND (0.02). */
  fractionVisible: number;
  /** Present when `labels` and `regionCount` were given. */
  regions?: RegionStats;
}

/** One just-noticeable difference in OKLab. */
export const JND = 0.02;

// ----------------------------------------------------------------------------
// OKLab (private copy of Ottosson's matrices, so dogpack stays independent)
// ----------------------------------------------------------------------------

function linearToOklab(r: number, g: number, b: number, out: Float64Array): void {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  out[0] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

// ----------------------------------------------------------------------------
// Built-in blur
// ----------------------------------------------------------------------------

/** Separable Gaussian, clamp-to-edge, truncated at `truncate` sigmas and renormalised. */
export function gaussianBlur(input: ChannelImage, sigma: number, truncate = 2): ChannelImage {
  const { width, height, data } = input;
  if (!(sigma > 0)) return { width, height, data: Float32Array.from(data) };
  const half = Math.max(1, Math.ceil(sigma * truncate));
  const kernel = new Float64Array(2 * half + 1);
  let total = 0;
  for (let i = -half; i <= half; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + half] = w;
    total += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i]! /= total;

  const tmp = new Float32Array(data.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let k = -half; k <= half; k++) {
        const xx = Math.min(width - 1, Math.max(0, x + k));
        s += kernel[k + half]! * data[row + xx]!;
      }
      tmp[row + x] = s;
    }
  }
  const out = new Float32Array(data.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let k = -half; k <= half; k++) {
        const yy = Math.min(height - 1, Math.max(0, y + k));
        s += kernel[k + half]! * tmp[yy * width + x]!;
      }
      out[y * width + x] = s;
    }
  }
  return { width, height, data: out };
}

// ----------------------------------------------------------------------------
// Targets
// ----------------------------------------------------------------------------

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * The image the painting is supposed to average to: each pixel takes its
 * region's target colour. `colors` are gamma-encoded sRGB in [0, 1] (what
 * generative-utilities' `regionMeanColors` returns, as `{r, g, b}`).
 */
export function targetFromRegions(
  labels: ArrayLike<number>,
  colors: ReadonlyArray<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
): MultiChannelImage<"linear-rgb"> {
  const n = width * height;
  if (labels.length !== n) throw new RangeError("labels must have width * height entries");
  const lin = colors.map((c) => [srgbToLinear(c.r), srgbToLinear(c.g), srgbToLinear(c.b)] as const);
  const ch = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    const c = lin[labels[i]!];
    if (!c) throw new RangeError(`label ${labels[i]} at index ${i} has no colour`);
    ch[0]![i] = c[0];
    ch[1]![i] = c[1];
    ch[2]![i] = c[2];
  }
  return { space: "linear-rgb", width, height, channels: ch };
}

// ----------------------------------------------------------------------------
// Evaluation
// ----------------------------------------------------------------------------

async function blurAll(
  image: MultiChannelImage<"linear-rgb">,
  options: AggregateOptions,
): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  for (const plane of image.channels) {
    const view: ChannelImage = { data: plane, width: image.width, height: image.height };
    const blurred = options.blur
      ? await options.blur.blur(view, options.sigma)
      : gaussianBlur(view, options.sigma, options.truncate ?? 2);
    out.push(blurred.data);
  }
  return out;
}

function percentile(sorted: Float32Array, p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

/**
 * Blur `rendered` and `target` alike and measure ΔEOK between them.
 * Images must be linear-rgb and the same size.
 */
export async function evaluateAggregate(
  rendered: MultiChannelImage<"linear-rgb">,
  target: MultiChannelImage<"linear-rgb">,
  options: AggregateOptions,
): Promise<AggregateReport> {
  const { width, height } = rendered;
  if (target.width !== width || target.height !== height) {
    throw new RangeError("rendered and target must be the same size");
  }
  if (rendered.space !== "linear-rgb" || target.space !== "linear-rgb") {
    throw new RangeError("rendered and target must be linear-rgb");
  }
  const [ra, ga, ba] = await blurAll(rendered, options);
  const [rb, gb, bb] = await blurAll(target, options);

  const n = width * height;
  const border = Math.max(0, Math.floor(options.border ?? 0));
  const counted = (i: number): boolean => {
    const x = i % width;
    const y = (i - x) / width;
    return x >= border && x < width - border && y >= border && y < height - border;
  };
  const de = new Float32Array(n);
  const p = new Float64Array(3);
  const q = new Float64Array(3);
  let sum = 0;
  let max = 0;
  let visible = 0;
  let used = 0;
  const kept: number[] = [];
  for (let i = 0; i < n; i++) {
    linearToOklab(ra![i]!, ga![i]!, ba![i]!, p);
    linearToOklab(rb![i]!, gb![i]!, bb![i]!, q);
    const d = Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
    de[i] = d;
    if (!counted(i)) continue;
    used++;
    kept.push(d);
    sum += d;
    if (d > max) max = d;
    if (d > JND) visible++;
  }
  const sorted = Float32Array.from(kept).sort();

  const report: AggregateReport = {
    deltaE: { data: de, width, height },
    mean: used ? sum / used : 0,
    p95: percentile(sorted, 0.95),
    max,
    fractionVisible: used ? visible / used : 0,
  };

  const { labels, regionCount } = options;
  if (labels && regionCount !== undefined) {
    if (labels.length !== n) throw new RangeError("labels must have width * height entries");
    const members: number[][] = Array.from({ length: regionCount }, () => []);
    for (let i = 0; i < n; i++) {
      const k = labels[i]!;
      if (!Number.isInteger(k) || k < 0 || k >= regionCount) {
        throw new RangeError(`label ${k} at index ${i} is outside [0, ${regionCount})`);
      }
      if (counted(i)) members[k]!.push(i);
    }
    const stats: RegionStats = {
      mean: new Float64Array(regionCount),
      p95: new Float64Array(regionCount),
      max: new Float64Array(regionCount),
      size: new Int32Array(regionCount),
    };
    for (let k = 0; k < regionCount; k++) {
      const idx = members[k]!;
      stats.size[k] = idx.length;
      if (idx.length === 0) continue;
      const vals = Float32Array.from(idx, (i) => de[i]!).sort();
      let s = 0;
      for (const v of vals) s += v;
      stats.mean[k] = s / vals.length;
      stats.p95[k] = percentile(vals, 0.95);
      stats.max[k] = vals[vals.length - 1]!;
    }
    report.regions = stats;
  }
  return report;
}