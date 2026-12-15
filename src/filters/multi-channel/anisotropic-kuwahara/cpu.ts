/**
 * CPU multi-channel anisotropic Kuwahara filter.
 *
 * A direct gather over each pixel's ellipse (see shared.ts for the
 * algorithm). There is no summed-area-table shortcut for rotated, smoothly
 * weighted sectors, so this costs O(pixels * ellipse area * channels):
 * fine as a fallback, but expect it to be one to two orders of magnitude
 * slower than the GPU backends at the default radius.
 *
 * This is the reference the GPU shaders mirror; keep them in sync if you
 * change the maths here. The shaders compute the same thing in a different
 * layout (vec4 lane per sector, one weighted-variance scalar per sector,
 * per-row ellipse x-range), so they agree to float32 rounding rather than
 * bit for bit.
 *
 * Supports both selection modes (see shared.ts): 'blend' (default) and
 * 'hard', the classic lowest-variance-quadrant rule on the oriented ellipse.
 */

import type { MultiChannelFilterCore } from '../../../interfaces/base.js';
import { BaseCPUStrategy } from '../../../base.js';
import {
  AKF_HARD_SECTORS,
  AKF_SECTORS,
  cloneImage,
  packFlowRGBA,
  resolveAnisotropicKuwaharaParams,
  type AnisotropicKuwaharaConfig,
  type KuwaharaColorSpace,
  type KuwaharaImage,
} from './shared.js';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const sq0 = (v: number) => (v > 0 ? v * v : 0);

/**
 * Polynomial sector weights (2010 paper) at local, unit-ellipse-normalized
 * coordinates (vx, vy) with |v| <= 0.5. Writes 8 weights into `w` and
 * returns their sum. Sectors 0, 2, 4, 6 are evaluated directly; 1, 3, 5, 7
 * on v rotated by 45 degrees, using the polynomial's rotational symmetry.
 */
function sectorWeights(vx: number, vy: number, zeta: number, eta: number, w: Float64Array): number {
  let vxx = zeta - eta * vx * vx;
  let vyy = zeta - eta * vy * vy;
  w[0] = sq0(vy + vxx);
  w[2] = sq0(-vx + vyy);
  w[4] = sq0(-vy + vxx);
  w[6] = sq0(vx + vyy);

  const rx = Math.SQRT1_2 * (vx - vy);
  const ry = Math.SQRT1_2 * (vx + vy);
  vxx = zeta - eta * rx * rx;
  vyy = zeta - eta * ry * ry;
  w[1] = sq0(ry + vxx);
  w[3] = sq0(-rx + vyy);
  w[5] = sq0(-ry + vxx);
  w[7] = sq0(rx + vyy);

  return w[0] + w[1] + w[2] + w[3] + w[4] + w[5] + w[6] + w[7];
}

/** Adds one weighted sample to sector `n` of the m (sum c, weight) / s (sum c^2) accumulators. */
function accumulate(
  m: Float64Array, s: Float64Array, n: number, wk: number,
  d0: number, d1: number, d2: number, d00: number, d11: number, d22: number
): void {
  const mo = n * 4;
  const so = n * 3;
  m[mo] += d0 * wk;
  m[mo + 1] += d1 * wk;
  m[mo + 2] += d2 * wk;
  m[mo + 3] += wk;
  s[so] += d00 * wk;
  s[so + 1] += d11 * wk;
  s[so + 2] += d22 * wk;
}

export class CPUAnisotropicKuwaharaFilter
  extends BaseCPUStrategy
  implements MultiChannelFilterCore<AnisotropicKuwaharaConfig, KuwaharaColorSpace>
{
  /** CPU is always available */
  static async isSupported(): Promise<boolean> {
    return true;
  }

  dispose(): void {}

  async apply(
    input: KuwaharaImage,
    params: Partial<AnisotropicKuwaharaConfig>
  ): Promise<KuwaharaImage> {
    const p = resolveAnisotropicKuwaharaParams(input, params);
    if (p.radius <= 0) return cloneImage(input);

    const { width, height } = input;
    const flow = packFlowRGBA(p.flowField);
    const { channelCount, zeta, eta, halfQ, varianceScale, radius, alpha, hard } = p;
    const [w0, w1, w2] = p.weights;

    // Missing planes read as a shared zero plane, so the inner loop can
    // always handle 3 lanes (mirrors the RGB packing on the GPU).
    const zero = new Float32Array(width * height);
    const p0 = input.channels[0];
    const p1 = channelCount > 1 ? input.channels[1] : zero;
    const p2 = channelCount > 2 ? input.channels[2] : zero;
    const out = input.channels.map(() => new Float32Array(width * height));

    const N = AKF_SECTORS;
    const m = new Float64Array(N * 4); // per sector: sum c0, c1, c2, weight
    const s = new Float64Array(N * 3); // per sector: sum c0^2, c1^2, c2^2
    const w = new Float64Array(N);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const fo = i * 4;

        // Orientation and anisotropy, robust to zero-length/NaN tangents.
        let tx = flow[fo];
        let ty = flow[fo + 1];
        let A = flow[fo + 2];
        const len = Math.hypot(tx, ty);
        if (len > 1e-6) {
          tx /= len;
          ty /= len;
        } else {
          tx = 1;
          ty = 0;
          A = 0;
        }
        A = A > 0 ? Math.min(A, 1) : 0; // also maps NaN -> 0

        const a = radius * clamp((alpha + A) / alpha, 0.1, 2);
        const b = radius * clamp(alpha / (alpha + A), 0.1, 2);
        const maxX = Math.floor(Math.sqrt(a * a * tx * tx + b * b * ty * ty));
        const maxY = Math.floor(Math.sqrt(a * a * ty * ty + b * b * tx * tx));
        const su = 0.5 / a;
        const sv = 0.5 / b;

        // Accumulate relative to the centre pixel: variance is shift
        // invariant, and it keeps E[x^2] - E[x]^2 well conditioned.
        const c0 = p0[i];
        const c1 = p1[i];
        const c2 = p2[i];

        m.fill(0);
        s.fill(0);

        for (let j = -maxY; j <= maxY; j++) {
          const row = clamp(y + j, 0, height - 1) * width;
          for (let k = -maxX; k <= maxX; k++) {
            // Offset in the ellipse's frame: u along the tangent, v across.
            const vx = (k * tx + j * ty) * su;
            const vy = (j * tx - k * ty) * sv;
            const rr = vx * vx + vy * vy;
            if (rr > 0.25) continue;

            if (hard) {
              // 4 hard quadrants in the ellipse's frame, flat weights.
              // Boundary samples go to both neighbours; the centre to all 4.
              const idx = row + clamp(x + k, 0, width - 1);
              const d0 = p0[idx] - c0;
              const d1 = p1[idx] - c1;
              const d2 = p2[idx] - c2;
              const d00 = d0 * d0;
              const d11 = d1 * d1;
              const d22 = d2 * d2;
              const px = vx >= 0, nx = vx <= 0, py = vy >= 0, ny = vy <= 0;
              if (px && py) accumulate(m, s, 0, 1, d0, d1, d2, d00, d11, d22);
              if (nx && py) accumulate(m, s, 1, 1, d0, d1, d2, d00, d11, d22);
              if (nx && ny) accumulate(m, s, 2, 1, d0, d1, d2, d00, d11, d22);
              if (px && ny) accumulate(m, s, 3, 1, d0, d1, d2, d00, d11, d22);
              continue;
            }

            const sum = sectorWeights(vx, vy, zeta, eta, w);
            if (!(sum > 0)) continue;
            const g = Math.exp(-3.125 * rr) / sum;

            const idx = row + clamp(x + k, 0, width - 1);
            const d0 = p0[idx] - c0;
            const d1 = p1[idx] - c1;
            const d2 = p2[idx] - c2;
            const d00 = d0 * d0;
            const d11 = d1 * d1;
            const d22 = d2 * d2;

            for (let n = 0; n < N; n++) {
              const wk = w[n] * g;
              if (wk === 0) continue;
              const mo = n * 4;
              const so = n * 3;
              m[mo] += d0 * wk;
              m[mo + 1] += d1 * wk;
              m[mo + 2] += d2 * wk;
              m[mo + 3] += wk;
              s[so] += d00 * wk;
              s[so + 1] += d11 * wk;
              s[so + 2] += d22 * wk;
            }
          }
        }

        if (hard) {
          // Classic Kuwahara: the single lowest-variance quadrant wins
          // (ties to the lower index). Combined variance in the same form as
          // the GPU shaders: sum_c w_c E[c^2] - sum_c w_c E[c]^2, clamped at 0.
          let best = Infinity;
          let b0 = 0, b1 = 0, b2 = 0;
          for (let n = 0; n < AKF_HARD_SECTORS; n++) {
            const mo = n * 4;
            const so = n * 3;
            const mw = m[mo + 3];
            if (!(mw > 0)) continue;
            const mean0 = m[mo] / mw;
            const mean1 = m[mo + 1] / mw;
            const mean2 = m[mo + 2] / mw;
            const sigma2 = Math.max(
              (w0 * s[so] + w1 * s[so + 1] + w2 * s[so + 2]) / mw -
                (w0 * mean0 * mean0 + w1 * mean1 * mean1 + w2 * mean2 * mean2),
              0
            );
            if (sigma2 < best) {
              best = sigma2;
              b0 = mean0; b1 = mean1; b2 = mean2;
            }
          }
          out[0][i] = c0 + b0;
          if (channelCount > 1) out[1][i] = c1 + b1;
          if (channelCount > 2) out[2][i] = c2 + b2;
          continue;
        }

        let acc0 = 0;
        let acc1 = 0;
        let acc2 = 0;
        let total = 0;
        for (let n = 0; n < N; n++) {
          const mo = n * 4;
          const so = n * 3;
          const mw = m[mo + 3];
          if (!(mw > 0)) continue;
          const mean0 = m[mo] / mw;
          const mean1 = m[mo + 1] / mw;
          const mean2 = m[mo + 2] / mw;
          const sigma2 =
            w0 * Math.abs(s[so] / mw - mean0 * mean0) +
            w1 * Math.abs(s[so + 1] / mw - mean1 * mean1) +
            w2 * Math.abs(s[so + 2] / mw - mean2 * mean2);
          const wk = 1 / (1 + Math.pow(varianceScale * sigma2, halfQ));
          acc0 += mean0 * wk;
          acc1 += mean1 * wk;
          acc2 += mean2 * wk;
          total += wk;
        }

        // total == 0 only if every sector's weight underflowed (absurd
        // varianceScale); leave the pixel unchanged rather than emit NaN.
        const inv = total > 0 ? 1 / total : 0;
        out[0][i] = c0 + acc0 * inv;
        if (channelCount > 1) out[1][i] = c1 + acc1 * inv;
        if (channelCount > 2) out[2][i] = c2 + acc2 * inv;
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
