/**
 * Shared types and parameter handling for the multi-channel median filter
 * (CPU / WebGL / WebGPU backends).
 *
 * Each output value is the median of the (2r+1)x(2r+1) neighborhood, taken
 * independently per channel (a "marginal" median). The output is therefore
 * always an actual input value, per channel, but the three channels of one
 * output pixel may come from different source pixels, so on strongly
 * colored edges it can produce colors that were not in the input. If that
 * matters, run it in a space where the channels are decorrelated (lab) or
 * use a vector median instead.
 *
 * Out-of-image samples use clamp-to-edge, so the window always holds exactly
 * (2r+1)^2 samples and the median is the exact middle element. Alpha, if
 * present, is passed through unfiltered.
 */

import {
  DEFAULT_MEDIAN_CONFIG,
  type MedianFilterConfig,
  type MultiChannelImage,
} from '../../../interfaces/base.js';
import { validateImage, type NonCircularColorSpace } from '../multichannel.js';

export { cloneImage, packRGBA, unpackRGBA } from '../multichannel.js';

/**
 * hsv / hsl are excluded: their hue channel is circular, so an ordering-based
 * statistic over it is meaningless across the 0/1 wrap.
 */
export type MedianColorSpace = NonCircularColorSpace;
export type MedianImage = MultiChannelImage<MedianColorSpace>;

/** No extra options beyond the single-channel config (`radius`). */
export type MultiChannelMedianConfig = MedianFilterConfig;

export interface ResolvedMedianParams {
  /** Integer radius >= 0. The window is (2 * radius + 1)^2. 0 means "no-op". */
  radius: number;
  channelCount: number;
}

export function resolveMedianParams(
  input: MedianImage,
  params: Partial<MultiChannelMedianConfig>
): ResolvedMedianParams {
  const channelCount = validateImage('Median', input);

  const rawRadius = params.radius ?? DEFAULT_MEDIAN_CONFIG.radius;
  if (!Number.isFinite(rawRadius)) {
    throw new Error(`Median: radius must be finite, got ${rawRadius}.`);
  }

  return { radius: Math.max(0, Math.floor(rawRadius)), channelCount };
}
