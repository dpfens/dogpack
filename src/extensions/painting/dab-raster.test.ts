import { describe, expect, it } from "@jest/globals";
import type { FlowField } from "../../interfaces/base.js";
import { dabShapeFromFlow, rasterizeDabs } from "./dab-raster.js";
import type { Dab } from "./dab-raster.js";

const sum = (a: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]!; return s; };
const circle = (x: number, y: number, r: number, color: [number, number, number], extra: Partial<Dab> = {}): Dab =>
  ({ x, y, rx: r, ry: r, angle: 0, color, ...extra });

describe("rasterizeDabs", () => {
  it("paints one opaque circle with the right area, colour and background", () => {
    const r = rasterizeDabs([circle(20, 20, 8, [1, 0, 0])], {
      width: 40, height: 40, colorSpace: "linear-rgb", background: [0, 0, 1],
    });
    const at = (x: number, y: number, c: number) => r.image.channels[c]![y * 40 + x]!;
    expect(r.image.space).toBe("linear-rgb");
    expect([at(20, 20, 0), at(20, 20, 1), at(20, 20, 2)]).toEqual([1, 0, 0]);
    expect([at(2, 2, 0), at(2, 2, 1), at(2, 2, 2)]).toEqual([0, 0, 1]);
    expect(r.visibleArea[0]!).toBeGreaterThan(Math.PI * 64 * 0.97);
    expect(r.visibleArea[0]!).toBeLessThan(Math.PI * 64 * 1.03);
    expect(r.coverage.data[2 * 40 + 2]).toBe(0);
    expect(r.coverage.data[20 * 40 + 20]).toBe(1);
  });

  it("anti-aliases the edge", () => {
    const r = rasterizeDabs([circle(20, 20, 8.3, [1, 1, 1])], { width: 40, height: 40, colorSpace: "linear-rgb" });
    const partial = Array.from(r.coverage.data).filter((v) => v > 0.02 && v < 0.98);
    expect(partial.length).toBeGreaterThan(20);
  });

  it("converts gamma-encoded colours to linear light", () => {
    const r = rasterizeDabs([circle(5, 5, 20, [0.5, 0.5, 0.5])], { width: 10, height: 10 });
    expect(r.image.channels[0]![55]!).toBeCloseTo(0.2140, 3);
  });

  it("measures what stays visible after occlusion (front-to-back)", () => {
    const back = circle(20, 20, 8, [1, 0, 0]);
    const front = circle(24, 20, 8, [0, 1, 0]);
    const r = rasterizeDabs([back, front], { width: 48, height: 40, colorSpace: "linear-rgb" });
    const full = Math.PI * 64;
    expect(r.visibleArea[1]!).toBeGreaterThan(full * 0.97);
    // back dab keeps its disc minus the lens where the two overlap:
    // lens = 2 R² acos(d / 2R) - (d / 2) sqrt(4R² - d²), R = 8, d = 4
    const lens = 2 * 64 * Math.acos(4 / 16) - 2 * Math.sqrt(256 - 16);
    expect(r.visibleArea[0]!).toBeGreaterThan((full - lens) * 0.97);
    expect(r.visibleArea[0]!).toBeLessThan((full - lens) * 1.03);
    // the front dab wins where they overlap
    expect(r.image.channels[1]![20 * 48 + 22]!).toBeCloseTo(1, 5);
    expect(r.image.channels[0]![20 * 48 + 22]!).toBeCloseTo(0, 5);
  });

  it("accounts for every bit of paint: sum of visible areas = sum of coverage", () => {
    const dabs: Dab[] = [];
    for (let i = 0; i < 60; i++) {
      dabs.push({ x: (i * 37) % 60, y: (i * 53) % 60, rx: 4 + (i % 3), ry: 3, angle: i, color: [0.5, 0.2, 0.7], opacity: 0.4 + 0.1 * (i % 5) });
    }
    const r = rasterizeDabs(dabs, { width: 60, height: 60 });
    expect(sum(r.visibleArea)).toBeCloseTo(sum(r.coverage.data), 1);
  });

  it("an opacity-0.5 dab over the background gives the half mix", () => {
    const r = rasterizeDabs([circle(5, 5, 20, [1, 1, 1], { opacity: 0.5 })], {
      width: 10, height: 10, colorSpace: "linear-rgb", background: [0, 0, 0],
    });
    expect(r.image.channels[0]![55]!).toBeCloseTo(0.5, 6);
    expect(r.coverage.data[55]!).toBeCloseTo(0.5, 6);
  });

  it("clips a dab to its region when labels are given", () => {
    const w = 30, h = 10;
    const labels = Int32Array.from({ length: w * h }, (_, i) => ((i % w) < 15 ? 0 : 1));
    const r = rasterizeDabs([circle(15, 5, 9, [1, 1, 1], { region: 1 })], {
      width: w, height: h, colorSpace: "linear-rgb", labels,
    });
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < 15; x++) expect(r.coverage.data[y * w + x]).toBe(0);
    }
    expect(r.coverage.data[5 * w + 20]!).toBe(1);
    // a dab with no region ignores the labels
    const r2 = rasterizeDabs([circle(15, 5, 9, [1, 1, 1])], { width: w, height: h, colorSpace: "linear-rgb", labels });
    expect(r2.coverage.data[5 * w + 10]!).toBe(1);
  });

  it("rotates elliptical dabs", () => {
    const e: Dab = { x: 25, y: 25, rx: 15, ry: 4, angle: Math.PI / 2, color: [1, 1, 1] };
    const r = rasterizeDabs([e], { width: 50, height: 50, colorSpace: "linear-rgb" });
    expect(r.coverage.data[38 * 50 + 25]!).toBe(1);   // long axis is vertical
    expect(r.coverage.data[25 * 50 + 38]!).toBe(0);
  });

  it("validates its inputs and skips degenerate dabs", () => {
    expect(() => rasterizeDabs([], { width: 0, height: 5 })).toThrow(RangeError);
    expect(() => rasterizeDabs([], { width: 5, height: 5, labels: [0, 1] })).toThrow(RangeError);
    const r = rasterizeDabs([{ x: 2, y: 2, rx: 0, ry: 3, angle: 0, color: [1, 1, 1] }], { width: 5, height: 5 });
    expect(r.visibleArea[0]).toBe(0);
  });
});

describe("bristle texture", () => {
  const stroke = (extra: Partial<Dab> = {}): Dab => ({ x: 40, y: 20, rx: 30, ry: 8, angle: 0, color: [1, 1, 1], ...extra });
  const paint = (d: Dab) => rasterizeDabs([d], { width: 80, height: 40, colorSpace: "linear-rgb" });

  it("is off by default and at 0: identical to a solid stroke", () => {
    const a = paint(stroke());
    const b = paint(stroke({ bristle: 0 }));
    expect(Array.from(b.coverage.data)).toEqual(Array.from(a.coverage.data));
  });

  it("thins the paint, never adds any, and leaves streaks across the stroke", () => {
    const solid = paint(stroke());
    const dry = paint(stroke({ bristle: 1, seed: 3 }));
    expect(sum(dry.coverage.data)).toBeLessThan(sum(solid.coverage.data) * 0.95);
    expect(sum(dry.coverage.data)).toBeGreaterThan(sum(solid.coverage.data) * 0.4);
    for (let i = 0; i < solid.coverage.data.length; i++) expect(dry.coverage.data[i]!).toBeLessThanOrEqual(solid.coverage.data[i]! + 1e-6);
    // streaks run along the stroke: down one column the coverage varies a lot, along a row it varies little
    const col = Array.from({ length: 9 }, (_, k) => dry.coverage.data[(16 + k) * 80 + 40]!);
    const row = Array.from({ length: 9 }, (_, k) => dry.coverage.data[20 * 80 + 33 + k]!);
    const spread = (a: number[]) => Math.max(...a) - Math.min(...a);
    expect(spread(col)).toBeGreaterThan(0.2);
    expect(spread(row)).toBeLessThan(spread(col));
  });

  it("shades the paint along the streaks without moving its average much", () => {
    const grey = (extra: Partial<Dab>): Dab => stroke({ color: [0.4, 0.4, 0.4], opacity: 1, ...extra });
    const solid = paint(grey({}));
    const dry = paint(grey({ bristle: 1, seed: 7 }));
    // where it is fully opaque the colour differs from the plain stroke: ridges and valleys
    const vals = Array.from({ length: 9 }, (_, k) => dry.image.channels[0]![(16 + k) * 80 + 25]!);
    expect(Math.max(...vals) - Math.min(...vals)).toBeGreaterThan(0.02);
    // the total light is close to the solid stroke's (less paint in the gaps, but the shading is zero-mean)
    expect(sum(dry.image.channels[0]!)).toBeGreaterThan(sum(solid.image.channels[0]!) * 0.7);
    expect(sum(dry.image.channels[0]!)).toBeLessThan(sum(solid.image.channels[0]!) * 1.02);
  });

  it("runs drier toward the trailing end", () => {
    const dry = paint(stroke({ bristle: 1, seed: 5 }));
    const cov = (x0: number, x1: number) => { let t = 0; for (let y = 0; y < 40; y++) for (let x = x0; x < x1; x++) t += dry.coverage.data[y * 80 + x]!; return t; };
    expect(cov(55, 70)).toBeLessThan(cov(10, 25));
  });

  it("is deterministic, and the seed changes the pattern", () => {
    const a = paint(stroke({ bristle: 0.8, seed: 1 })), b = paint(stroke({ bristle: 0.8, seed: 1 })), c = paint(stroke({ bristle: 0.8, seed: 2 }));
    expect(Array.from(b.coverage.data)).toEqual(Array.from(a.coverage.data));
    expect(Array.from(c.coverage.data)).not.toEqual(Array.from(a.coverage.data));
  });

  it("does nothing to strokes too thin to hold streaks", () => {
    const thin = paint(stroke({ ry: 0.9, bristle: 1 }));
    const solid = paint(stroke({ ry: 0.9 }));
    expect(Array.from(thin.coverage.data)).toEqual(Array.from(solid.coverage.data));
  });

  it("keeps the books: visible areas still add up to the paint on the canvas", () => {
    const dabs: Dab[] = Array.from({ length: 40 }, (_, i) => ({
      x: (i * 29) % 70 + 5, y: (i * 17) % 30 + 5, rx: 14, ry: 5, angle: i * 0.4, color: [0.3, 0.6, 0.9] as [number, number, number], bristle: 0.7, opacity: 0.9,
    }));
    const r = rasterizeDabs(dabs, { width: 80, height: 40 });
    expect(sum(r.visibleArea)).toBeCloseTo(sum(r.coverage.data), 1);
  });
});

function flowStub(t: { x: number; y: number }, anis: number): FlowField {
  return { width: 10, height: 10, getTangent: () => t, getAnisotropy: () => anis, getMagnitude: () => 1, packRGBA: () => new Float32Array(0) };
}

describe("dabShapeFromFlow", () => {
  it("orients along the tangent, stretches with anisotropy, preserves area", () => {
    const s = dabShapeFromFlow(flowStub({ x: 0, y: 1 }, 1), 3.7, 4.2, { radius: 5, maxAspect: 4 });
    expect(s.angle).toBeCloseTo(Math.PI / 2, 9);
    expect(s.rx / s.ry).toBeCloseTo(4, 9);
    expect(s.rx * s.ry).toBeCloseTo(25, 9);
    const mid = dabShapeFromFlow(flowStub({ x: 1, y: 0 }, 0.5), 1, 1, { radius: 5, maxAspect: 3 });
    expect(mid.rx / mid.ry).toBeCloseTo(2, 9);
  });

  it("stays round with no anisotropy or a degenerate tangent", () => {
    const a = dabShapeFromFlow(flowStub({ x: 1, y: 0 }, 0), 1, 1, { radius: 5 });
    expect(a.rx).toBeCloseTo(5, 9);
    const b = dabShapeFromFlow(flowStub({ x: 0, y: 0 }, 1), 1, 1, { radius: 5 });
    expect(b).toEqual({ rx: 5, ry: 5, angle: 0 });
  });
});