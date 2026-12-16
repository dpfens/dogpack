import { describe, expect, it } from "@jest/globals";
import type { ChannelImage, MultiChannelImage } from "../../interfaces/base.js";
import { evaluateAggregate, gaussianBlur, JND, targetFromRegions } from "./aggregate-eval.js";

const flat = (w: number, h: number, r: number, g: number, b: number): MultiChannelImage<"linear-rgb"> => ({
  space: "linear-rgb", width: w, height: h,
  channels: [new Float32Array(w * h).fill(r), new Float32Array(w * h).fill(g), new Float32Array(w * h).fill(b)],
});

describe("gaussianBlur", () => {
  it("leaves a constant image alone, including at the borders", () => {
    const img: ChannelImage = { width: 9, height: 7, data: new Float32Array(63).fill(0.3) };
    const out = gaussianBlur(img, 2);
    for (const v of out.data) expect(v).toBeCloseTo(0.3, 6);
  });
  it("spreads an impulse symmetrically and conserves it away from borders", () => {
    const data = new Float32Array(41 * 41); data[20 * 41 + 20] = 1;
    const out = gaussianBlur({ width: 41, height: 41, data }, 2);
    let s = 0; for (const v of out.data) s += v;
    expect(s).toBeCloseTo(1, 5);
    expect(out.data[20 * 41 + 18]).toBeCloseTo(out.data[20 * 41 + 22]!, 7);
    expect(out.data[18 * 41 + 20]).toBeCloseTo(out.data[20 * 41 + 18]!, 7);
  });
  it("sigma 0 copies", () => {
    const img: ChannelImage = { width: 2, height: 1, data: Float32Array.from([1, 2]) };
    const out = gaussianBlur(img, 0);
    expect(Array.from(out.data)).toEqual([1, 2]);
    expect(out.data).not.toBe(img.data);
  });
});

describe("evaluateAggregate", () => {
  it("reports zero for identical images", async () => {
    const a = flat(20, 20, 0.2, 0.3, 0.4);
    const r = await evaluateAggregate(a, flat(20, 20, 0.2, 0.3, 0.4), { sigma: 2 });
    expect(r.max).toBeLessThan(1e-6);
    expect(r.fractionVisible).toBe(0);
  });

  it("measures a flat offset as its OKLab distance", async () => {
    const r = await evaluateAggregate(flat(20, 20, 0.5, 0.5, 0.5), flat(20, 20, 0.45, 0.45, 0.45), { sigma: 1 });
    expect(r.mean).toBeGreaterThan(JND);
    expect(r.fractionVisible).toBe(1);
    expect(r.p95).toBeCloseTo(r.mean, 4);
  });

  it("sees a fine checkerboard of two colours as its linear mean", async () => {
    const w = 40, h = 40;
    const img = flat(w, h, 0, 0, 0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = (x + y) % 2 ? 0.8 : 0.2;
      for (const c of img.channels) c[y * w + x] = v;
    }
    const r = await evaluateAggregate(img, flat(w, h, 0.5, 0.5, 0.5), { sigma: 3, border: 6 });
    expect(r.max).toBeLessThan(JND / 4);
    // the replicated-edge blur biases the very border, which `border` leaves out
    const edge = await evaluateAggregate(img, flat(w, h, 0.5, 0.5, 0.5), { sigma: 3 });
    expect(edge.max).toBeGreaterThan(JND);
    // unblurred it would be glaring
    const raw = await evaluateAggregate(img, flat(w, h, 0.5, 0.5, 0.5), { sigma: 0 });
    expect(raw.mean).toBeGreaterThan(0.1);
  });

  it("uses an injected blur", async () => {
    let calls = 0;
    const blur = { blur: async (i: ChannelImage) => { calls++; return i; } };
    await evaluateAggregate(flat(8, 8, 0.1, 0.1, 0.1), flat(8, 8, 0.1, 0.1, 0.1), { sigma: 2, blur });
    expect(calls).toBe(6);
  });

  it("breaks the error down by region", async () => {
    const w = 20, h = 10;
    const labels = Int32Array.from({ length: w * h }, (_, i) => ((i % w) < 10 ? 0 : 1));
    const target = targetFromRegions(labels, [{ r: 0.5, g: 0.5, b: 0.5 }, { r: 0.5, g: 0.5, b: 0.5 }], w, h);
    const rendered = flat(w, h, 0, 0, 0);
    for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) rendered.channels[c]![i] = labels[i] === 0 ? 0.2140 : 0.2140 * 0.5;
    const r = await evaluateAggregate(rendered, target, { sigma: 0, labels, regionCount: 2 });
    expect(r.regions!.mean[0]!).toBeLessThan(1e-3);
    expect(r.regions!.mean[1]!).toBeGreaterThan(0.1);
    expect(Array.from(r.regions!.size)).toEqual([100, 100]);
  });

  it("validates sizes and labels", async () => {
    await expect(evaluateAggregate(flat(4, 4, 0, 0, 0), flat(5, 4, 0, 0, 0), { sigma: 1 })).rejects.toThrow(RangeError);
    await expect(evaluateAggregate(flat(2, 2, 0, 0, 0), flat(2, 2, 0, 0, 0), { sigma: 1, labels: [0, 1, 2, 5], regionCount: 3 })).rejects.toThrow(RangeError);
  });
});

describe("targetFromRegions", () => {
  it("fills each pixel with its region colour in linear light", () => {
    const t = targetFromRegions([0, 1], [{ r: 1, g: 0, b: 0 }, { r: 0.5, g: 0.5, b: 0.5 }], 2, 1);
    expect(t.space).toBe("linear-rgb");
    expect(t.channels[0]![0]).toBe(1);
    expect(t.channels[0]![1]!).toBeCloseTo(0.2140, 3);
    expect(() => targetFromRegions([2], [{ r: 0, g: 0, b: 0 }], 1, 1)).toThrow(RangeError);
  });
});