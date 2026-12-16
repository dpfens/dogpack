/**
 * Dab rasterizer: paints many small oriented ellipses ("dabs") into a
 * linear-light image, front to back, and reports how much of each dab actually
 * stays visible.
 *
 * Why front to back: later dabs cover earlier ones, so the colour the eye
 * averages is weighted by each dab's VISIBLE area, not its count. Walking the
 * list in reverse while tracking per-pixel transmittance T gives every dab's
 * exact contribution, a_i * T, in one pass:
 *
 *     colour += a_i * T * c_i;  visible_i += a_i * T;  T *= (1 - a_i)
 *
 * and whatever light is left (T) goes to the background.
 *
 * The output is always LINEAR light, because that is the space the eye (and
 * any blur used to judge the result) averages in. See `aggregate-eval.ts`.
 *
 * Only types are imported from the rest of dogpack, so this module has no
 * runtime dependency on it.
 */
import type { ChannelImage, FlowField, MultiChannelImage } from "../../interfaces/base.js";

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

export interface Dab {
  /** Centre, in pixels (pixel (i, j) has its centre at (i + 0.5, j + 0.5)). */
  x: number;
  y: number;
  /** Semi-axis along `angle`, in pixels. */
  rx: number;
  /** Semi-axis across `angle`, in pixels. */
  ry: number;
  /** Direction of the rx axis, radians. */
  angle: number;
  /** Colour as [r, g, b] in the space named by `RasterOptions.colorSpace`. */
  color: readonly [number, number, number];
  /** Paint opacity in [0, 1]. Default 1. */
  opacity?: number;
  /**
   * With `RasterOptions.labels`: the dab only paints pixels whose label equals
   * this, so a region's dabs stay inside the region.
   */
  region?: number;
  /**
   * Bristle texture in [0, 1]: streaks run along the stroke, lower in opacity
   * and darker between bristles, and get stronger toward its trailing (+angle)
   * end, like a brush running dry. The shading is centred so a stroke keeps its
   * average colour. 0 (default) paints a solid stroke. Strokes thinner than ~1 px have
   * no room for streaks, and the effect fades in over the next ~2.5 px of width.
   */
  bristle?: number;
  /**
   * Pattern seed for `bristle`. Default: the dab's index in the list, so a
   * given list always paints the same.
   */
  seed?: number;
}

export interface RasterOptions {
  width: number;
  height: number;
  /** Space of `dab.color` and `background`. Default 'rgb' (gamma-encoded sRGB, 0-1). */
  colorSpace?: "rgb" | "linear-rgb";
  /** Shows through where no dab covers. Default black. */
  background?: readonly [number, number, number];
  /** Anti-aliasing ramp width, in pixels. Default 1. */
  edgeSoftness?: number;
  /** One label per pixel (row-major). Used only by dabs that carry a `region`. */
  labels?: ArrayLike<number>;
}

export interface RasterResult {
  /** The painting, linear light. */
  image: MultiChannelImage<"linear-rgb">;
  /** 1 - transmittance: how much of each pixel is paint rather than background. */
  coverage: ChannelImage;
  /**
   * `visibleArea[i]` is dab i's visible area in pixels (its anti-aliased
   * footprint minus what later dabs cover). Dabs near 0 are buried.
   */
  visibleArea: Float64Array;
}

// ----------------------------------------------------------------------------
// Colour transfer (private; same curve the rest of the pipeline uses)
// ----------------------------------------------------------------------------

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// ----------------------------------------------------------------------------
// Bristle pattern
// ----------------------------------------------------------------------------

/** Small integer hash -> [0, 1). */
function hash01(n: number): number {
  let h = (n | 0) + 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ----------------------------------------------------------------------------
// Rasterization
// ----------------------------------------------------------------------------

/** Paint `dabs` (listed back to front, like a painter would) into a new linear-light image. */
export function rasterizeDabs(dabs: ReadonlyArray<Dab>, options: RasterOptions): RasterResult {
  const { width, height } = options;
  if (!(width > 0 && height > 0) || !Number.isInteger(width) || !Number.isInteger(height)) {
    throw new RangeError("width and height must be positive integers");
  }
  const labels = options.labels;
  if (labels && labels.length !== width * height) {
    throw new RangeError("labels must have width * height entries");
  }
  const toLinear = (options.colorSpace ?? "rgb") === "rgb" ? srgbToLinear : (v: number) => v;
  const soft = Math.max(1e-3, options.edgeSoftness ?? 1);
  const n = width * height;

  const acc = [new Float32Array(n), new Float32Array(n), new Float32Array(n)] as const;
  const trans = new Float32Array(n).fill(1);
  const visible = new Float64Array(dabs.length);

  for (let i = dabs.length - 1; i >= 0; i--) {
    const d = dabs[i]!;
    const opacity = d.opacity ?? 1;
    if (!(d.rx > 0 && d.ry > 0) || opacity <= 0) continue;
    const cr = toLinear(d.color[0]);
    const cg = toLinear(d.color[1]);
    const cb = toLinear(d.color[2]);
    const cos = Math.cos(d.angle);
    const sin = Math.sin(d.angle);
    const hx = Math.hypot(d.rx * cos, d.ry * sin) + soft;
    const hy = Math.hypot(d.rx * sin, d.ry * cos) + soft;
    const x0 = Math.max(0, Math.floor(d.x - hx));
    const x1 = Math.min(width - 1, Math.ceil(d.x + hx));
    const y0 = Math.max(0, Math.floor(d.y - hy));
    const y1 = Math.min(height - 1, Math.ceil(d.y + hy));
    const clip = labels !== undefined && d.region !== undefined;
    // Bristle streaks: three cosines across the stroke's width, phases and frequencies from the seed.
    const room = Math.min(1, Math.max(0, (d.ry - 1) / 2.5));
    const bristle = Math.min(1, Math.max(0, d.bristle ?? 0)) * room;
    const sd = (d.seed ?? i) * 4 + 1;
    const f0 = 5 + 4 * hash01(sd), f1 = 9 + 6 * hash01(sd + 1), f2 = 15 + 8 * hash01(sd + 2);
    const p0 = 6.2831853 * hash01(sd + 3), p1 = 6.2831853 * hash01(sd + 4), p2 = 6.2831853 * hash01(sd + 5);
    const ry = d.ry, rxInv = 1 / d.rx;
    const irx2 = 1 / (d.rx * d.rx);
    const iry2 = 1 / (d.ry * d.ry);
    let vis = 0;

    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - d.y;
      for (let px = x0; px <= x1; px++) {
        const idx = py * width + px;
        if (clip && labels![idx] !== d.region) continue;
        const t = trans[idx]!;
        if (t < 1e-5) continue;
        const dx = px + 0.5 - d.x;
        const u = dx * cos + dy * sin;
        const v = -dx * sin + dy * cos;
        // Normalised radius (1 on the boundary) and first-order signed distance
        // to the boundary in pixels: (1 - r) / |grad r|.
        const r = Math.sqrt(u * u * irx2 + v * v * iry2);
        let cover: number;
        if (r < 1e-9) {
          cover = 1;
        } else {
          const grad = Math.sqrt(u * u * irx2 * irx2 + v * v * iry2 * iry2) / r;
          const sd = (1 - r) / grad;
          cover = sd <= -soft * 0.5 ? 0 : sd >= soft * 0.5 ? 1 : 0.5 + sd / soft;
        }
        if (cover <= 0) continue;
        let a = cover * opacity;
        let shade = 1;
        if (bristle > 0) {
          const vn = v / ry;                                   // across the stroke, -1..1
          const raw = (Math.cos(f0 * vn + p0) + Math.cos(f1 * vn + p1) + Math.cos(f2 * vn + p2)) / 3;
          const streak = Math.min(1, Math.max(0, 0.45 + 1.1 * raw));          // 0 = bare canvas between bristles
          const tail = 0.3 + 0.7 * Math.min(1, Math.max(0, 0.5 + 0.5 * u * rxInv)); // drier toward +angle
          a *= 1 - 0.75 * bristle * tail * (1 - streak);
          // Paint ridges: lighter where bristles are loaded, darker between them. Centred on the streak's
          // mean (about 0.45) so the stroke's average colour is left alone.
          shade = 1 + 0.4 * bristle * (streak - 0.45);
        }
        const w = a * t;
        acc[0][idx]! += w * cr * shade;
        acc[1][idx]! += w * cg * shade;
        acc[2][idx]! += w * cb * shade;
        trans[idx] = t * (1 - a);
        vis += w;
      }
    }
    visible[i] = vis;
  }

  const bg = options.background ?? [0, 0, 0];
  const bgr = toLinear(bg[0]);
  const bgg = toLinear(bg[1]);
  const bgb = toLinear(bg[2]);
  const coverage = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = trans[i]!;
    acc[0][i]! += t * bgr;
    acc[1][i]! += t * bgg;
    acc[2][i]! += t * bgb;
    coverage[i] = 1 - t;
  }

  return {
    image: { space: "linear-rgb", width, height, channels: [acc[0], acc[1], acc[2]] },
    coverage: { data: coverage, width, height },
    visibleArea: visible,
  };
}

// ----------------------------------------------------------------------------
// Dab shapes from a flow field
// ----------------------------------------------------------------------------

export interface FlowDabOptions {
  /** Radius of a round dab of the same area, pixels. */
  radius: number;
  /** Longest allowed rx/ry, reached where the flow is perfectly coherent. Default 3. */
  maxAspect?: number;
  /** Exponent on the anisotropy; above 1 keeps dabs round except along strong lines. Default 1. */
  anisotropyPower?: number;
}

/**
 * Shape a dab at pixel (x, y) from the edge tangent flow: the long axis runs
 * along the tangent, and the dab is more elongated the more coherent the flow
 * is. Area is preserved (rx * ry = radius²), so the same Poisson spacing covers
 * the canvas whatever the flow does. Where the tangent is degenerate the dab
 * stays round.
 */
export function dabShapeFromFlow(
  flow: FlowField,
  x: number,
  y: number,
  options: FlowDabOptions,
): Pick<Dab, "rx" | "ry" | "angle"> {
  const maxAspect = Math.max(1, options.maxAspect ?? 3);
  const power = options.anisotropyPower ?? 1;
  const px = Math.min(flow.width - 1, Math.max(0, Math.floor(x)));
  const py = Math.min(flow.height - 1, Math.max(0, Math.floor(y)));
  const t = flow.getTangent(px, py);
  const len = Math.hypot(t.x, t.y);
  const anis = Math.min(1, Math.max(0, flow.getAnisotropy(px, py)));
  if (!(len > 1e-9) || !Number.isFinite(len)) {
    return { rx: options.radius, ry: options.radius, angle: 0 };
  }
  const aspect = 1 + (maxAspect - 1) * Math.pow(anis, power);
  const s = Math.sqrt(aspect);
  return { rx: options.radius * s, ry: options.radius / s, angle: Math.atan2(t.y, t.x) };
}