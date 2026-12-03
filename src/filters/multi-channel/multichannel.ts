/**
 * Helpers shared by the multi-channel edge-aware filters (bilateral, median, ...)
 * that are independent of any one filter's parameters: image validation,
 * channel-weight resolution, cloning, and RGBA packing for the GPU backends.
 *
 * (The Kuwahara filter has private copies of cloneImage/packRGBA/unpackRGBA in
 * its own shared.ts; these are the same functions made generic over the color
 * space, so it can switch to them whenever convenient.)
 */

import {
  CHANNEL_COUNTS,
  type ColorSpace,
  type MultiChannelImage,
} from '../../interfaces/base.js';

/** GPU backends pack planar channels into one RGBA texel / vec4 per pixel. */
export const MAX_PACKED_CHANNELS = 3;

/**
 * hsv / hsl are excluded by the filters that average or compare channel
 * values arithmetically: their hue channel is circular, so means and
 * differences are wrong across the 0/1 wrap. Convert to rgb / linear-rgb /
 * lab first.
 */
export type NonCircularColorSpace = Exclude<ColorSpace, 'hsv' | 'hsl'>;

/**
 * Check that the image's plane count and plane lengths match its color space.
 * @returns the channel count
 */
export function validateImage(name: string, input: MultiChannelImage): number {
  const channelCount = CHANNEL_COUNTS[input.space];
  if (input.channels.length !== channelCount) {
    throw new Error(
      `${name}: ${input.space} image must have ${channelCount} channel(s), got ${input.channels.length}.`
    );
  }
  const planeSize = input.width * input.height;
  for (const plane of input.channels) {
    if (plane.length !== planeSize) {
      throw new Error(`${name}: channel plane length does not match width * height.`);
    }
  }
  return channelCount;
}

/** Validate per-channel weights (default: 1 each) and zero-pad to 3 entries. */
export function resolveChannelWeights(
  name: string,
  space: ColorSpace,
  channelCount: number,
  channelWeights: number[] | undefined
): [number, number, number] {
  const w = channelWeights ?? new Array<number>(channelCount).fill(1);
  if (w.length !== channelCount) {
    throw new Error(
      `${name}: channelWeights has ${w.length} entries but ${space} has ${channelCount} channel(s).`
    );
  }
  if (w.some(v => !Number.isFinite(v) || v < 0)) {
    throw new Error(`${name}: channelWeights must be finite and >= 0.`);
  }
  return [w[0] ?? 0, w[1] ?? 0, w[2] ?? 0];
}

/** New image with the same shape/space/alpha as `like` but the given planes. */
export function withChannels<S extends ColorSpace>(
  like: MultiChannelImage<S>,
  channels: Float32Array[]
): MultiChannelImage<S> {
  return {
    space: like.space,
    width: like.width,
    height: like.height,
    channels,
    ...(like.alpha ? { alpha: new Float32Array(like.alpha) } : {}),
  };
}

/** Deep copy (used for the radius < 1 no-op path). */
export function cloneImage<S extends ColorSpace>(input: MultiChannelImage<S>): MultiChannelImage<S> {
  return withChannels(input, input.channels.map(c => new Float32Array(c)));
}

/** Interleave up to 3 planar channels into RGBA32F-style packed pixels (unused lanes = 0). */
export function packRGBA<S extends ColorSpace>(input: MultiChannelImage<S>): Float32Array<ArrayBuffer> {
  const n = input.width * input.height;
  const packed = new Float32Array(n * 4);
  for (let c = 0; c < input.channels.length; c++) {
    const plane = input.channels[c];
    for (let i = 0; i < n; i++) packed[i * 4 + c] = plane[i];
  }
  return packed;
}

/** Inverse of packRGBA(): build the output image from packed pixels, passing alpha through. */
export function unpackRGBA<S extends ColorSpace>(
  packed: Float32Array,
  like: MultiChannelImage<S>
): MultiChannelImage<S> {
  const n = like.width * like.height;
  const channels: Float32Array[] = [];
  for (let c = 0; c < like.channels.length; c++) {
    const plane = new Float32Array(n);
    for (let i = 0; i < n; i++) plane[i] = packed[i * 4 + c];
    channels.push(plane);
  }
  return withChannels(like, channels);
}
