/**
 * CPU multi-channel median filter.
 *
 * Per channel, gathers the edge-clamped (2r+1)^2 window into a scratch buffer
 * and selects the middle element with quickselect (expected O(window) per
 * pixel, no full sort).
 */

import type { MultiChannelFilterCore } from '../../../interfaces/base.js';
import { BaseCPUStrategy } from '../../../base.js';
import { withChannels } from '../multichannel.js';
import {
  cloneImage,
  resolveMedianParams,
  type MedianColorSpace,
  type MedianImage,
  type MultiChannelMedianConfig,
} from './shared.js';

function median3(a: number, b: number, c: number): number {
  return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
}

/**
 * Returns the k-th smallest (0-based) of a[0..n). Partially reorders `a`.
 * Hoare-style quickselect with a median-of-three pivot value.
 */
function selectKth(a: Float32Array, n: number, k: number): number {
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const pivot = median3(a[lo], a[(lo + hi) >> 1], a[hi]);
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        const t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    }
    // Now a[lo..j] <= pivot, a[i..hi] >= pivot, and anything between equals it.
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return a[k];
  }
  return a[k];
}

export class CPUMedianFilter
  extends BaseCPUStrategy
  implements MultiChannelFilterCore<MultiChannelMedianConfig, MedianColorSpace>
{
  /** CPU is always available */
  static async isSupported(): Promise<boolean> {
    return true;
  }

  dispose(): void {}

  async apply(
    input: MedianImage,
    params: Partial<MultiChannelMedianConfig>
  ): Promise<MedianImage> {
    const { radius } = resolveMedianParams(input, params);
    if (radius < 1) return cloneImage(input);

    const { width, height } = input;
    const side = 2 * radius + 1;
    const n = side * side;
    const mid = n >> 1; // n is odd: exact middle element
    const scratch = new Float32Array(n);

    // Edge-clamped column index per (x, offset), so the gather does no clamping.
    const colIndex = new Int32Array(width * side);
    for (let x = 0; x < width; x++) {
      for (let k = 0; k < side; k++) {
        colIndex[x * side + k] = Math.min(width - 1, Math.max(0, x + k - radius));
      }
    }

    const out = input.channels.map(plane => {
      const dst = new Float32Array(width * height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let m = 0;
          for (let ky = 0; ky < side; ky++) {
            const rowBase = Math.min(height - 1, Math.max(0, y + ky - radius)) * width;
            for (let kx = 0; kx < side; kx++) {
              scratch[m++] = plane[rowBase + colIndex[x * side + kx]];
            }
          }
          dst[y * width + x] = selectKth(scratch, n, mid);
        }
      }
      return dst;
    });

    return withChannels(input, out);
  }
}
