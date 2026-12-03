/**
 * CPU multi-channel Kuwahara filter.
 *
 * Quadrant sums and sums-of-squares come from summed-area tables (Float64,
 * built over an edge-clamped padded image), so cost is O(pixels * channels)
 * independent of radius.
 */

import type { MultiChannelFilterCore } from '../../../interfaces/base.js';
import { BaseCPUStrategy } from '../../../base.js';
import {
  cloneImage,
  resolveKuwaharaParams,
  type KuwaharaColorSpace,
  type KuwaharaImage,
  type MultiChannelKuwaharaConfig,
} from './shared.js';

/**
 * Inclusive-rectangle sum from a summed-area table with (stride = paddedWidth + 1)
 * and a leading zero row/column.
 */
function rectSum(table: Float64Array, stride: number, x0: number, y0: number, x1: number, y1: number): number {
  return (
    table[(y1 + 1) * stride + (x1 + 1)] -
    table[y0 * stride + (x1 + 1)] -
    table[(y1 + 1) * stride + x0] +
    table[y0 * stride + x0]
  );
}

/**
 * Build summed-area tables of v and v^2 over the plane, padded by `radius`
 * on every side with clamp-to-edge.
 */
function buildTables(
  plane: Float32Array,
  width: number,
  height: number,
  radius: number
): { sum: Float64Array; sumSq: Float64Array; stride: number } {
  const pw = width + 2 * radius;
  const ph = height + 2 * radius;
  const stride = pw + 1;
  const sum = new Float64Array(stride * (ph + 1));
  const sumSq = new Float64Array(stride * (ph + 1));

  for (let py = 0; py < ph; py++) {
    const sy = Math.min(height - 1, Math.max(0, py - radius));
    let rowSum = 0;
    let rowSumSq = 0;
    for (let px = 0; px < pw; px++) {
      const sx = Math.min(width - 1, Math.max(0, px - radius));
      const v = plane[sy * width + sx];
      rowSum += v;
      rowSumSq += v * v;
      const idx = (py + 1) * stride + (px + 1);
      sum[idx] = sum[idx - stride] + rowSum;
      sumSq[idx] = sumSq[idx - stride] + rowSumSq;
    }
  }
  return { sum, sumSq, stride };
}

export class CPUKuwaharaFilter
  extends BaseCPUStrategy
  implements MultiChannelFilterCore<MultiChannelKuwaharaConfig, KuwaharaColorSpace>
{
  /** CPU is always available */
  static async isSupported(): Promise<boolean> {
    return true;
  }

  dispose(): void {}

  async apply(
    input: KuwaharaImage,
    params: Partial<MultiChannelKuwaharaConfig>
  ): Promise<KuwaharaImage> {
    const { radius, channelCount, weights } = resolveKuwaharaParams(input, params);
    if (radius < 1) return cloneImage(input);

    const { width, height } = input;
    const area = (radius + 1) * (radius + 1);

    const tables = input.channels.map(plane => buildTables(plane, width, height, radius));
    const out = input.channels.map(() => new Float32Array(width * height));

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Padded coordinates of quadrant (qx, qy) in {0,1}^2: left/top quadrants
        // cover original [x - r, x] == padded [x, x + r]; right/bottom ones cover
        // original [x, x + r] == padded [x + r, x + 2r].
        let bestVar = Infinity;
        let bestX0 = 0;
        let bestY0 = 0;

        for (let q = 0; q < 4; q++) {
          const x0 = x + (q & 1) * radius;
          const y0 = y + (q >> 1) * radius;
          const x1 = x0 + radius;
          const y1 = y0 + radius;

          let variance = 0;
          for (let c = 0; c < channelCount; c++) {
            const w = weights[c];
            if (w === 0) continue;
            const t = tables[c];
            const mean = rectSum(t.sum, t.stride, x0, y0, x1, y1) / area;
            const meanSq = rectSum(t.sumSq, t.stride, x0, y0, x1, y1) / area;
            variance += w * Math.max(0, meanSq - mean * mean);
          }

          // Strict '<' keeps the first quadrant on ties (matches GPU shaders).
          if (variance < bestVar) {
            bestVar = variance;
            bestX0 = x0;
            bestY0 = y0;
          }
        }

        const i = y * width + x;
        for (let c = 0; c < channelCount; c++) {
          const t = tables[c];
          out[c][i] = rectSum(t.sum, t.stride, bestX0, bestY0, bestX0 + radius, bestY0 + radius) / area;
        }
      }
    }

    return {
      space: input.space,
      width,
      height,
      channels: out,
      ...(input.alpha ? { alpha: new Float32Array(input.alpha) } : {}),
    };
  }
}