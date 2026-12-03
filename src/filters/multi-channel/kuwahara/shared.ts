/**
 * Shared types and parameter handling for the multi-channel Kuwahara filter
 * (CPU / WebGL / WebGPU backends).
 *
 * The filter splits the (2r+1)x(2r+1) window around each pixel into four
 * overlapping (r+1)x(r+1) quadrants, and outputs the per-channel mean of the
 * quadrant whose *combined* variance is lowest. For multi-channel images the
 * combined variance is the weighted sum of per-channel variances, so all
 * channels agree on one quadrant (no color fringing from picking a different
 * region per channel).
 */

import {
  CHANNEL_COUNTS,
  DEFAULT_KUWAHARA_CONFIG,
  type ColorSpace,
  type KuwaharaFilterConfig,
  type MultiChannelImage,
} from '../../../interfaces/base.js';

/**
 * hsv / hsl are excluded: their hue channel is circular, so the plain
 * arithmetic mean this filter computes is wrong across the 0/1 wrap.
 * Convert to rgb / linear-rgb / lab first.
 */
export type KuwaharaColorSpace = Exclude<ColorSpace, 'hsv' | 'hsl'>;
export type KuwaharaImage = MultiChannelImage<KuwaharaColorSpace>;

export interface MultiChannelKuwaharaConfig extends KuwaharaFilterConfig {
  /**
   * Per-channel weight in the quadrant-selection variance (one entry per
   * channel, all >= 0). Default: 1 for every channel.
   *
   * Only affects which quadrant wins; the output mean is always computed for
   * every channel. Note that Lab is stored in native units (L 0-100,
   * a/b ~ +-128), so with equal weights the variance is already dominated by
   * L and a/b; adjust weights if you want different behavior.
   */
  channelWeights?: number[];
}

export interface ResolvedKuwaharaParams {
  /** Integer radius >= 0. Quadrants are (radius + 1) x (radius + 1). */
  radius: number;
  channelCount: number;
  /** Selection weights, zero-padded to 3 entries (GPU backends pack to RGB(A)). */
  weights: [number, number, number];
}

export const MAX_KUWAHARA_CHANNELS = 3;

export function resolveKuwaharaParams(
  input: KuwaharaImage,
  params: Partial<MultiChannelKuwaharaConfig>
): ResolvedKuwaharaParams {
  const channelCount = CHANNEL_COUNTS[input.space];
  if (input.channels.length !== channelCount) {
    throw new Error(
      `Kuwahara: ${input.space} image must have ${channelCount} channel(s), got ${input.channels.length}.`
    );
  }
  const planeSize = input.width * input.height;
  for (const plane of input.channels) {
    if (plane.length !== planeSize) {
      throw new Error('Kuwahara: channel plane length does not match width * height.');
    }
  }

  const rawRadius = params.radius ?? DEFAULT_KUWAHARA_CONFIG.radius;
  if (!Number.isFinite(rawRadius)) {
    throw new Error(`Kuwahara: radius must be finite, got ${rawRadius}.`);
  }
  const radius = Math.max(0, Math.floor(rawRadius));

  const w = params.channelWeights ?? new Array<number>(channelCount).fill(1);
  if (w.length !== channelCount) {
    throw new Error(
      `Kuwahara: channelWeights has ${w.length} entries but ${input.space} has ${channelCount} channel(s).`
    );
  }
  if (w.some(v => !Number.isFinite(v) || v < 0)) {
    throw new Error('Kuwahara: channelWeights must be finite and >= 0.');
  }

  return {
    radius,
    channelCount,
    weights: [w[0] ?? 0, w[1] ?? 0, w[2] ?? 0],
  };
}

/** Deep copy (used for the radius < 1 no-op path). */
export function cloneImage(input: KuwaharaImage): KuwaharaImage {
  return {
    space: input.space,
    width: input.width,
    height: input.height,
    channels: input.channels.map(c => new Float32Array(c)),
    ...(input.alpha ? { alpha: new Float32Array(input.alpha) } : {}),
  };
}

/** Interleave up to 3 planar channels into RGBA32F-style packed pixels (unused lanes = 0). */
export function packRGBA(input: KuwaharaImage): Float32Array<ArrayBuffer> {
  const n = input.width * input.height;
  const packed = new Float32Array(n * 4);
  for (let c = 0; c < input.channels.length; c++) {
    const plane = input.channels[c];
    for (let i = 0; i < n; i++) packed[i * 4 + c] = plane[i];
  }
  return packed;
}

/** Inverse of packRGBA(): build the output image from packed pixels, passing alpha through. */
export function unpackRGBA(packed: Float32Array, like: KuwaharaImage): KuwaharaImage {
  const n = like.width * like.height;
  const channels: Float32Array[] = [];
  for (let c = 0; c < like.channels.length; c++) {
    const plane = new Float32Array(n);
    for (let i = 0; i < n; i++) plane[i] = packed[i * 4 + c];
    channels.push(plane);
  }
  return {
    space: like.space,
    width: like.width,
    height: like.height,
    channels,
    ...(like.alpha ? { alpha: new Float32Array(like.alpha) } : {}),
  };
}