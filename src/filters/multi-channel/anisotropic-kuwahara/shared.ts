/**
 * Shared types and parameter handling for the multi-channel anisotropic
 * Kuwahara filter (CPU / WebGL / WebGPU backends).
 *
 * Based on:
 *   Kyprianidis, Kang & Döllner, "Image and Video Abstraction by Anisotropic
 *   Kuwahara Filtering", Computer Graphics Forum 28(7), 2009.
 *   Kyprianidis, Semmo, Kang & Döllner, "Anisotropic Kuwahara Filtering with
 *   Polynomial Weighting Functions", EG UK TPCG 2010.
 *
 * Per pixel, the filter:
 *   1. Reads the edge tangent t and anisotropy A from the flow field.
 *   2. Builds an ellipse aligned with t, with semi-axes
 *        a = r * clamp((alpha + A) / alpha, 0.1, 2)   (along the edge)
 *        b = r * clamp(alpha / (alpha + A), 0.1, 2)   (across the edge)
 *      so A = 0 gives a circle (generalized Kuwahara) and A -> 1 an ellipse
 *      stretched along the edge.
 *   3. Splits it into 8 overlapping sectors with the 2010 polynomial weights
 *      (no weight texture, no convolution) times a Gaussian falloff.
 *   4. Blends the per-sector means, each weighted by
 *        1 / (1 + (varianceScale * sigma2)^(q/2))
 *      where sigma2 is the channelWeights-weighted sum of per-channel
 *      variances. All channels share one set of sector weights, so there is
 *      no colour fringing.
 *
 * With `selection: 'hard'`, steps 3 and 4 are replaced by the classic
 * Kuwahara rule applied to the same oriented ellipse:
 *   3'. Splits it into 4 hard quadrants in the ellipse's own frame (along /
 *       across the edge), with flat weights. Samples on a quadrant boundary
 *       belong to both neighbours and the centre pixel to all four, as in
 *       the classic filter's overlapping quadrants.
 *   4'. Outputs the mean of the single quadrant with the lowest combined
 *       variance (ties go to the lower quadrant index). No blending, so the
 *       result has the classic filter's hard-edged "dabs", but oriented
 *       along the flow. q, zeta, eta and varianceScale have no effect.
 *
 * Unlike the classic Kuwahara filter, the sectors are rotated and smoothly
 * weighted, so there is no summed-area-table shortcut: cost is
 * O(pixels * ellipse area * channels).
 *
 * Coordinate convention: the flow field and the image share the planar
 * row-major layout (index = y * width + x, y increasing downward in data
 * order). The GPU backends use texelFetch / buffer indexing in that same
 * data space, so no y-flip is involved anywhere.
 */

import type { FlowField } from '../../../interfaces/base.js';
import {
  resolveKuwaharaParams,
  type KuwaharaColorSpace,
  type KuwaharaImage,
} from '../kuwahara/shared.js';

export { cloneImage, packRGBA, unpackRGBA } from '../kuwahara/shared.js';
export type { KuwaharaColorSpace, KuwaharaImage };

/** Fixed sector count. The weight evaluation (and both shaders) are unrolled for 8. */
export const AKF_SECTORS = 8;

/** Sector count in 'hard' selection mode (quadrants in the ellipse's frame). */
export const AKF_HARD_SECTORS = 4;

export type AnisotropicKuwaharaSelection = 'blend' | 'hard';

export interface AnisotropicKuwaharaConfig {
  /**
   * Base radius r in pixels (default: 6). The ellipse's semi-axes range over
   * [0.1r, 2r] depending on local anisotropy, so the sampling footprint can be
   * up to 4r+1 pixels across. Need not be an integer. 0 is a no-op.
   */
  radius: number;

  /**
   * Sharpness q (default: 8). Exponent of the sector-variance weighting:
   * higher q moves toward hard "lowest-variance sector wins" behaviour
   * (crisper, more clustered); lower q blends sectors more evenly (softer).
   */
  q: number;

  /**
   * Eccentricity tuning alpha > 0 (default: 1). Smaller alpha produces more
   * elongated ellipses for the same anisotropy.
   */
  alpha: number;

  /**
   * Sector overlap at the filter origin for the polynomial weights (zeta).
   * Default: 2 / radius, the value suggested in the 2010 paper so that all
   * sectors overlap at the centre pixel.
   */
  zeta?: number;

  /**
   * Zero-crossing angle (radians) of each sector's polynomial weight
   * (default: 3*pi/16, i.e. 3*pi/(2N) for N = 8, as in the 2010 paper).
   * Determines eta = (zeta + cos(angle)) / sin(angle)^2. Sensible range is
   * roughly pi/8 .. pi/4; larger means wider, more overlapping sectors.
   */
  zeroCrossing: number;

  /**
   * Multiplier applied to the combined sector variance before raising it to
   * q/2. Unlike classic Kuwahara's argmin, this weighting is NOT scale
   * invariant, so the right value depends on the channel units. Default
   * comes from DEFAULT_AKF_VARIANCE_SCALE for the input's colour space.
   */
  varianceScale?: number;

  /**
   * Per-channel weight in the sector variance (one entry per channel, all
   * >= 0). Default: 1 for every channel. Only affects how sectors are
   * weighted; every channel's mean is always output. Same meaning as
   * MultiChannelKuwaharaConfig.channelWeights.
   */
  channelWeights?: number[];

  /**
   * How sector results are combined (default: 'blend').
   * - 'blend': the papers' smooth, variance-weighted mix of 8 overlapping
   *   polynomial sectors. Soft, watercolour-like abstraction.
   * - 'hard': classic Kuwahara selection (lowest-variance quadrant wins) on
   *   the oriented ellipse. Hard-edged brush "dabs" that follow the flow.
   *   q, zeta, zeroCrossing and varianceScale are ignored.
   */
  selection?: AnisotropicKuwaharaSelection;

  /**
   * Edge tangent flow for THIS image (required; width/height must match).
   * Typically a TangentFlowField from ETFComputer.compute() or
   * computeMultiChannel(). Only the tangent and anisotropy are used.
   *
   * A field without anisotropy data reads A = 0 everywhere, which silently
   * degrades this to an isotropic (generalized) Kuwahara filter.
   *
   * Pass this per call to apply(), not to create(): a flow field belongs to
   * one image. AnisotropicKuwaharaFilter.create() drops it if given.
   */
  flowField: FlowField;
}

/**
 * Default varianceScale per colour space.
 *
 * The reference implementation works on RGB in [0, 1] and uses 255 * sigma2,
 * with sigma2 summed over three channels. The other entries are chosen so a
 * neutral (grey) image behaves about the same in every space:
 *   - gray: one channel instead of three equal ones -> 3 * 255.
 *   - lab:  L is 0-100 instead of 0-1, so variance is ~1e4x larger and only
 *           one channel carries a neutral signal -> 3 * 255 / 1e4.
 *           Chromatic edges in a/b (+-128) weigh in on top of that; adjust
 *           channelWeights if they dominate.
 */
export const DEFAULT_AKF_VARIANCE_SCALE: Record<KuwaharaColorSpace, number> = {
  gray: 765,
  rgb: 255,
  'linear-rgb': 255,
  lab: 0.0765,
};

export const DEFAULT_ANISOTROPIC_KUWAHARA_CONFIG: Omit<
  AnisotropicKuwaharaConfig,
  'flowField' | 'zeta' | 'varianceScale' | 'channelWeights'
> = {
  radius: 6,
  q: 8,
  alpha: 1,
  zeroCrossing: (3 * Math.PI) / 16,
};

export interface ResolvedAnisotropicKuwaharaParams {
  radius: number;
  /** q / 2, the exponent actually applied to (varianceScale * sigma2). */
  halfQ: number;
  alpha: number;
  zeta: number;
  eta: number;
  varianceScale: number;
  channelCount: number;
  /** Variance weights, zero-padded to 3 entries (GPU backends pack to RGB(A)). */
  weights: [number, number, number];
  /** True for selection: 'hard' (see AnisotropicKuwaharaConfig.selection). */
  hard: boolean;
  flowField: FlowField;
}

function finite(name: string, value: number, check: (v: number) => boolean, rule: string): number {
  if (!Number.isFinite(value) || !check(value)) {
    throw new Error(`AnisotropicKuwahara: ${name} must be ${rule}, got ${value}.`);
  }
  return value;
}

export function resolveAnisotropicKuwaharaParams(
  input: KuwaharaImage,
  params: Partial<AnisotropicKuwaharaConfig>
): ResolvedAnisotropicKuwaharaParams {
  // Reuse the plain Kuwahara checks for channel count, plane sizes and
  // channelWeights. Its radius handling (integer floor) is ignored here.
  const { channelCount, weights } = resolveKuwaharaParams(input, {
    channelWeights: params.channelWeights,
  });

  const d = DEFAULT_ANISOTROPIC_KUWAHARA_CONFIG;
  const radius = finite('radius', params.radius ?? d.radius, v => v >= 0, 'finite and >= 0');
  const q = finite('q', params.q ?? d.q, v => v > 0, 'finite and > 0');
  const alpha = finite('alpha', params.alpha ?? d.alpha, v => v > 0, 'finite and > 0');
  const zeroCrossing = finite(
    'zeroCrossing',
    params.zeroCrossing ?? d.zeroCrossing,
    v => v > 0 && v < Math.PI / 2,
    'in (0, pi/2)'
  );
  const zeta = finite(
    'zeta',
    params.zeta ?? (radius > 0 ? 2 / radius : 1),
    v => v > 0,
    'finite and > 0'
  );
  const varianceScale = finite(
    'varianceScale',
    params.varianceScale ?? DEFAULT_AKF_VARIANCE_SCALE[input.space],
    v => v >= 0,
    'finite and >= 0'
  );

  const selection = params.selection ?? 'blend';
  if (selection !== 'blend' && selection !== 'hard') {
    throw new Error(`AnisotropicKuwahara: selection must be 'blend' or 'hard', got ${String(selection)}.`);
  }

  const sinZ = Math.sin(zeroCrossing);
  const eta = (zeta + Math.cos(zeroCrossing)) / (sinZ * sinZ);

  const flowField = params.flowField;
  if (!flowField) {
    throw new Error(
      'AnisotropicKuwahara: params.flowField is required (pass the ETF for this image to apply()).'
    );
  }
  if (flowField.width !== input.width || flowField.height !== input.height) {
    throw new Error(
      `AnisotropicKuwahara: flow field is ${flowField.width}x${flowField.height} ` +
        `but the image is ${input.width}x${input.height}.`
    );
  }

  return {
    radius, halfQ: q / 2, alpha, zeta, eta, varianceScale, channelCount, weights,
    hard: selection === 'hard', flowField,
  };
}

/**
 * Flow field as interleaved [tx, ty, anisotropy, magnitude] per pixel. Uses
 * FlowField.packRGBA() when the implementation provides it (TangentFlowField
 * does); otherwise falls back to per-pixel getter calls.
 */
export function packFlowRGBA(field: FlowField): Float32Array<ArrayBuffer> {
  const { width, height } = field;
  const n = width * height;

  const fast = field.packRGBA?.();
  if (fast) {
    if (fast.length !== n * 4) {
      throw new Error(
        `AnisotropicKuwahara: flowField.packRGBA() returned ${fast.length} floats, expected ${n * 4}.`
      );
    }
    return fast;
  }

  const out = new Float32Array(n * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const t = field.getTangent(x, y);
      out[o] = t.x;
      out[o + 1] = t.y;
      out[o + 2] = field.getAnisotropy(x, y);
      out[o + 3] = field.getMagnitude(x, y);
    }
  }
  return out;
}
