/**
 * CPU multi-channel bilateral filter.
 *
 * Direct O(pixels * (2r+1)^2 * channels) evaluation with a precomputed
 * spatial kernel and a joint range weight across all channels. Accumulation
 * is done in float64.
 */

import type { MultiChannelFilterCore } from '../../../interfaces/base.js';
import { BaseCPUStrategy } from '../../../base.js';
import { withChannels } from '../multichannel.js';
import {
  cloneImage,
  resolveBilateralParams,
  type BilateralColorSpace,
  type BilateralImage,
  type MultiChannelBilateralConfig,
} from './shared.js';

export class CPUBilateralFilter
  extends BaseCPUStrategy
  implements MultiChannelFilterCore<MultiChannelBilateralConfig, BilateralColorSpace>
{
  /** CPU is always available */
  static async isSupported(): Promise<boolean> {
    return true;
  }

  dispose(): void {}

  async apply(
    input: BilateralImage,
    params: Partial<MultiChannelBilateralConfig>
  ): Promise<BilateralImage> {
    const { radius, channelCount, weights, invTwoSigmaS2, invTwoSigmaR2 } =
      resolveBilateralParams(input, params);
    if (radius < 1) return cloneImage(input);

    const { width, height } = input;
    const planes = input.channels;
    const out = planes.map(() => new Float32Array(width * height));

    // Spatial kernel, indexed [(dy + r) * side + (dx + r)].
    const side = 2 * radius + 1;
    const spatial = new Float64Array(side * side);
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        spatial[(dy + radius) * side + (dx + radius)] = Math.exp(-(dx * dx + dy * dy) * invTwoSigmaS2);
      }
    }

    // Edge-clamped column index per (x, dx), so the inner loop does no clamping.
    const colIndex = new Int32Array(width * side);
    for (let x = 0; x < width; x++) {
      for (let k = 0; k < side; k++) {
        colIndex[x * side + k] = Math.min(width - 1, Math.max(0, x + k - radius));
      }
    }

    const centre = new Float64Array(channelCount);
    const acc = new Float64Array(channelCount);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        for (let c = 0; c < channelCount; c++) {
          centre[c] = planes[c][i];
          acc[c] = 0;
        }
        let wSum = 0;

        for (let ky = 0; ky < side; ky++) {
          const rowBase = Math.min(height - 1, Math.max(0, y + ky - radius)) * width;
          for (let kx = 0; kx < side; kx++) {
            const j = rowBase + colIndex[x * side + kx];

            let d2 = 0;
            for (let c = 0; c < channelCount; c++) {
              const w = weights[c];
              if (w === 0) continue;
              const d = planes[c][j] - centre[c];
              d2 += w * d * d;
            }

            const wt = spatial[ky * side + kx] * Math.exp(-d2 * invTwoSigmaR2);
            wSum += wt;
            for (let c = 0; c < channelCount; c++) acc[c] += wt * planes[c][j];
          }
        }

        // The centre sample has weight 1, so wSum >= 1.
        for (let c = 0; c < channelCount; c++) out[c][i] = acc[c] / wSum;
      }
    }

    return withChannels(input, out);
  }
}
