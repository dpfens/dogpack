/**
 * Shared types and parameter handling for the multi-channel bilateral filter
 * (CPU / WebGL / WebGPU backends).
 *
 * Each output pixel is a weighted mean of its (2r+1)x(2r+1) neighborhood,
 * with weight
 *
 *   w(p, q) = exp(-|p - q|^2 / (2 sigmaSpatial^2))
 *           * exp(-D(p, q)  / (2 sigmaRange^2))
 *
 * where D is the *joint* weighted squared distance across all channels,
 *
 *   D(p, q) = sum_c channelWeights[c] * (I_c(p) - I_c(q))^2.
 *
 * Using one joint range weight (rather than filtering each channel on its
 * own) means every channel blends the same neighbors, so an edge in any
 * channel protects all of them and there is no color fringing.
 *
 * Out-of-image samples use clamp-to-edge, matching the other filters.
 * Alpha, if present, is passed through unfiltered.
 */

import {
  DEFAULT_BILATERAL_CONFIG,
  type BilateralFilterConfig,
  type MultiChannelImage,
} from '../../../interfaces/base.js';
import {
  resolveChannelWeights,
  validateImage,
  type NonCircularColorSpace,
} from '../multichannel.js';

export { cloneImage, packRGBA, unpackRGBA } from '../multichannel.js';

export type BilateralColorSpace = NonCircularColorSpace;
export type BilateralImage = MultiChannelImage<BilateralColorSpace>;

export interface MultiChannelBilateralConfig extends BilateralFilterConfig {
  /**
   * Per-channel weight in the joint range distance (one entry per channel,
   * all >= 0). Default: 1 for every channel.
   *
   * `sigmaRange` is expressed in the image's native channel units, so choose
   * it (and these weights) with the color space in mind:
   * - gray / rgb / linear-rgb are in [0, 1]; the default 0.1 is sensible.
   * - lab is stored in native units (L 0-100, a/b ~ +-128); with equal
   *   weights a sigmaRange around 5-15 is a typical starting point.
   * A weight of 0 makes that channel ignored when judging similarity (it is
   * still smoothed).
   */
  channelWeights?: number[];
}

export interface ResolvedBilateralParams {
  /** Integer radius >= 0. The window is (2 * radius + 1)^2. 0 means "no-op". */
  radius: number;
  channelCount: number;
  /** Range weights, zero-padded to 3 entries (GPU backends pack to RGB(A)). */
  weights: [number, number, number];
  /** 1 / (2 * sigmaSpatial^2) */
  invTwoSigmaS2: number;
  /** 1 / (2 * sigmaRange^2) */
  invTwoSigmaR2: number;
}

export function resolveBilateralParams(
  input: BilateralImage,
  params: Partial<MultiChannelBilateralConfig>
): ResolvedBilateralParams {
  const channelCount = validateImage('Bilateral', input);

  const sigmaSpatial = params.sigmaSpatial ?? DEFAULT_BILATERAL_CONFIG.sigmaSpatial;
  const sigmaRange = params.sigmaRange ?? DEFAULT_BILATERAL_CONFIG.sigmaRange;
  const radiusMultiplier = params.radiusMultiplier ?? DEFAULT_BILATERAL_CONFIG.radiusMultiplier ?? 2;

  if (!Number.isFinite(sigmaSpatial) || sigmaSpatial < 0) {
    throw new Error(`Bilateral: sigmaSpatial must be finite and >= 0, got ${sigmaSpatial}.`);
  }
  if (!Number.isFinite(sigmaRange) || sigmaRange <= 0) {
    throw new Error(`Bilateral: sigmaRange must be finite and > 0, got ${sigmaRange}.`);
  }
  if (!Number.isFinite(radiusMultiplier) || radiusMultiplier < 0) {
    throw new Error(`Bilateral: radiusMultiplier must be finite and >= 0, got ${radiusMultiplier}.`);
  }

  const radius = Math.ceil(sigmaSpatial * radiusMultiplier);

  return {
    radius,
    channelCount,
    weights: resolveChannelWeights('Bilateral', input.space, channelCount, params.channelWeights),
    invTwoSigmaS2: sigmaSpatial > 0 ? 1 / (2 * sigmaSpatial * sigmaSpatial) : 0,
    invTwoSigmaR2: 1 / (2 * sigmaRange * sigmaRange),
  };
}
