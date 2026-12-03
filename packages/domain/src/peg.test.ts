import { describe, expect, it } from "vitest";
import { pegCheck } from "./peg.js";

describe("pegCheck", () => {
  it("rejects non-positive spot inputs", () => {
    expect(pegCheck({ spotAmountIn: 0n, spotAmountOut: 1n, decimalsIn: 6, decimalsOut: 6, twapTick: 0, twapToken0IsUsdc: true, fetchedAtMs: 0 }, 50).ok).toBe(false);
  });
  it("rejects non-integer ticks", () => {
    expect(pegCheck({ spotAmountIn: 1n, spotAmountOut: 1n, decimalsIn: 0, decimalsOut: 0, twapTick: 0.5, twapToken0IsUsdc: true, fetchedAtMs: 0 }, 50).ok).toBe(false);
  });
});
