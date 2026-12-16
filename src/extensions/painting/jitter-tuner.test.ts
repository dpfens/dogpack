import { describe, expect, it } from "@jest/globals";
import { tuneRegionScales } from "./jitter-tuner.js";

describe("tuneRegionScales", () => {
  it("finds the largest scale meeting the budget in each region", async () => {
    const c = [0.01, 0.03, 0.06, 0.2];            // error = c * scale
    const r = await tuneRegionScales({
      regionCount: 4, budget: 0.015,
      evaluate: (s) => Array.from(s, (v, k) => c[k]! * v),
    });
    expect(r.scales[0]).toBe(1);                   // meets the budget at full texture
    for (let k = 1; k < 4; k++) {
      const ideal = 0.015 / c[k]!;
      expect(r.scales[k]!).toBeLessThanOrEqual(ideal + 1e-12);
      expect(r.scales[k]!).toBeGreaterThan(ideal - 0.005);
      expect(r.errors[k]!).toBeLessThanOrEqual(0.015);
      expect(r.feasible[k]).toBe(1);
    }
    expect(r.evaluations).toBeLessThanOrEqual(2 + 8);
  });

  it("flags regions whose floor already misses the budget", async () => {
    const r = await tuneRegionScales({
      regionCount: 2, budget: 0.015,
      evaluate: (s) => [0.05 + 0.1 * s[0]!, 0.01 * s[1]!],
    });
    expect(r.feasible[0]).toBe(0);
    expect(r.scales[0]).toBe(0);
    expect(r.feasible[1]).toBe(1);
    expect(r.scales[1]).toBe(1);
  });

  it("stops after one evaluation when everything is fine", async () => {
    let calls = 0;
    const r = await tuneRegionScales({ regionCount: 3, evaluate: () => { calls++; return [0, 0, 0]; } });
    expect(calls).toBe(1);
    expect(r.evaluations).toBe(1);
  });

  it("copes with a noisy, non-monotone error", async () => {
    let seed = 7;
    const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 0.004; };
    const r = await tuneRegionScales({ regionCount: 1, budget: 0.015, evaluate: (s) => [0.04 * s[0]! + noise()] });
    expect(r.errors[0]!).toBeLessThanOrEqual(0.015);
    expect(r.scales[0]!).toBeGreaterThan(0.25);
  });

  it("works with async evaluators and validates the result length", async () => {
    const r = await tuneRegionScales({ regionCount: 1, evaluate: async (s) => [0.03 * s[0]!] });
    expect(r.scales[0]!).toBeGreaterThan(0.45);
    await expect(tuneRegionScales({ regionCount: 2, evaluate: () => [0] })).rejects.toThrow(RangeError);
  });
});