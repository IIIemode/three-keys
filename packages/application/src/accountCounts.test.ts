import { describe, expect, it } from "vitest";
import { SponsorAccountCounts } from "./accountCounts.js";
import { SlidingWindowLimiter } from "./rateLimiter.js";
import { formatUnits, MarketWatcher } from "./market.js";

describe("SponsorAccountCounts", () => {
  it("asks the mirror for the hour, the day and the total, and caches the answer for 10 seconds", async () => {
    let calls = 0; const since: number[] = []; const clock = { value: 100_000_000 };
    const counts = new SponsorAccountCounts({ mirror: { createdBySponsorSince: async (_id, from) => { calls += 1; since.push(from); return from < clock.value - 40 * 86_400_000 ? 9 : from > clock.value - 4_000_000 ? 1 : 4; } }, clock: { nowMs: () => clock.value }, sponsorAccountId: "0.0.5" });
    expect(await counts.read(clock.value)).toEqual({ hour: 1, day: 4, total: 9 }); await counts.read(clock.value + 9_000); expect(calls).toBe(3);
    clock.value += 11_000; await counts.read(clock.value); expect(calls).toBe(6); expect(Math.min(...since)).toBe(100_000_000 - 50 * 86_400_000);
  });
  it("answers 503 before the first successful load instead of counting zero", async () => {
    const counts = new SponsorAccountCounts({ mirror: { createdBySponsorSince: async () => { throw new Error("mirror down"); } }, clock: { nowMs: () => 1000 }, sponsorAccountId: "0.0.5" });
    await expect(counts.read(1000)).rejects.toMatchObject({ status: 503, message: "account limits not loaded yet" }); expect(counts.snapshot().asOf).toBeNull();
  });
  it("keeps the last value for ten minutes after a failed refresh and answers 503 beyond that", async () => {
    let fail = false; const clock = { value: 0 };
    const counts = new SponsorAccountCounts({ mirror: { createdBySponsorSince: async () => { if (fail) throw new Error("mirror down"); return 3; } }, clock: { nowMs: () => clock.value }, sponsorAccountId: "0.0.5" });
    clock.value = 20_000; expect(await counts.read(20_000)).toEqual({ hour: 3, day: 3, total: 3 });
    fail = true; clock.value = 20_000 + 600_000; expect(await counts.read(clock.value)).toEqual({ hour: 3, day: 3, total: 3 });
    clock.value = 20_000 + 600_001; await expect(counts.read(clock.value)).rejects.toMatchObject({ status: 503, message: "account limits are stale" });
    fail = false; clock.value += 1000; expect(await counts.read(clock.value)).toEqual({ hour: 3, day: 3, total: 3 });
  });
  it("shares one refresh between concurrent readers", async () => {
    let calls = 0; const counts = new SponsorAccountCounts({ mirror: { createdBySponsorSince: async () => { calls += 1; await new Promise((resolve) => setTimeout(resolve, 5)); return 1; } }, clock: { nowMs: () => 5 }, sponsorAccountId: "0.0.5" });
    await Promise.all([counts.read(5), counts.read(5), counts.read(5)]); expect(calls).toBe(3);
  });
});

describe("SlidingWindowLimiter", () => {
  it("allows a limited number of hits per key inside the window and frees them afterwards", () => {
    const limiter = new SlidingWindowLimiter(2, 1000);
    expect([limiter.take("a", 0), limiter.take("a", 1), limiter.take("a", 2), limiter.take("b", 2)]).toEqual([true, true, false, true]);
    expect(limiter.take("a", 1001)).toBe(true);
  });
  it("never remembers more keys than its bound", () => {
    const limiter = new SlidingWindowLimiter(1, 1_000_000, 3); for (let key = 0; key < 10; key += 1) limiter.record(`k${key}`, key);
    expect(limiter.has("k0", 20)).toBe(true); expect(limiter.has("k9", 20)).toBe(false);
  });
});

describe("MarketWatcher", () => {
  const reading = { spotAmountIn: 1_000_000n, spotAmountOut: 1_000_100n, decimalsIn: 6, decimalsOut: 6, twapTick: 0, twapToken0IsUsdc: true, fetchedAtMs: 1 };
  const stress = { ethUsd30mPct: 0.4, btcEth30mPct: -0.1, fetchedAtMs: 1 };
  const holdings = { holdings: async () => ({ hbarTinybar: 1_234_567_890_123n, tokens: [{ symbol: "USDC", balance: 5_500_000n, decimals: 6 }, { symbol: "SAUCE", balance: 12_000_000n, decimals: 6 }] }) };
  it("formats balances, the peg verdict and the stress reading for the public panel", async () => {
    const watcher = new MarketWatcher({ holdings, market: { readPeg: async () => reading, readStress: async () => stress }, treasuryAccountId: () => "0.0.50", tokens: [{ symbol: "USDC", tokenId: "0.0.1" }, { symbol: "SAUCE", tokenId: "0.0.2" }], maxPegDeviationBps: 50, nowMs: () => 7 });
    await watcher.tick(); const snapshot = watcher.snapshot();
    expect(snapshot.treasury).toEqual({ hbar: "12345.67", usdc: "5.50", sauce: "12.00", asOf: 7 }); expect(snapshot.peg).toMatchObject({ ok: true, limitBps: 50, deviationBps: expect.any(Number) }); expect(snapshot.stress).toMatchObject({ ethUsd30mPct: 0.4 });
  });
  it("keeps the last good part when one source fails", async () => {
    let fail = false; const watcher = new MarketWatcher({ holdings, market: { readPeg: async () => { if (fail) throw new Error("rpc"); return reading; }, readStress: async () => { throw new Error("rpc"); } }, treasuryAccountId: () => "0.0.50", tokens: [], maxPegDeviationBps: 50, nowMs: () => 7 });
    await watcher.tick(); fail = true; await watcher.tick();
    expect(watcher.snapshot().peg).not.toBeNull(); expect(watcher.snapshot().stress).toBeNull();
  });
  it("marks the peg and stress readings stale after five minutes without a good read, never before", async () => {
    let fail = false; const clock = { value: 1_000_000 };
    const watcher = new MarketWatcher({ holdings, market: { readPeg: async () => { if (fail) throw new Error("rpc"); return { ...reading, fetchedAtMs: clock.value }; }, readStress: async () => { if (fail) throw new Error("rpc"); return { ...stress, fetchedAtMs: clock.value }; } }, treasuryAccountId: () => "0.0.50", tokens: [], maxPegDeviationBps: 50, nowMs: () => clock.value });
    await watcher.tick(); fail = true; clock.value += 300_000; await watcher.tick();
    expect(watcher.snapshot().peg).toMatchObject({ ok: true, fetchedAtMs: 1_000_000, stale: false }); expect(watcher.snapshot().stress).toMatchObject({ fetchedAtMs: 1_000_000, stale: false });
    clock.value += 1; expect(watcher.snapshot().peg).toMatchObject({ ok: true, stale: true }); expect(watcher.snapshot().stress).toMatchObject({ stale: true });
  });
  it("formats units without floating point", () => { expect(formatUnits(123_456_789n, 8, 4)).toBe("1.2345"); expect(formatUnits(5n, 6)).toBe("0.00"); });
});
