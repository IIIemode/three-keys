import { describe, expect, it } from "vitest";
import { bodyHash, type PolicyConfig, type ScheduledSwapBody } from "@three-keys/domain";
import { Deliberate, type DeliberateDeps } from "./deliberate.js";
import type { MirrorSchedule, PriorDecision } from "./ports.js";

const yes = '{"vote":"yes","confidence":0.9,"reasons":["within policy"]}';
const no = '{"vote":"no","confidence":0.9,"reasons":["risk"]}';
const address = (digit: string): string => `0x${digit.repeat(40)}`;
const config: PolicyConfig = { treasuryAccountId: "0.0.999", treasuryEvmAddress: address("a"), routerEvmAddress: address("b"), swapSelector: "0x7ff36ab5", whbarEvmAddress: address("c"), tokenEvmAddress: { USDC: address("d"), SAUCE: address("e") }, perPitchCapTinybar: 1_000n, dailyCapTinybar: 10_000n, maxSlippageBps: 200, maxQuoteAgeMs: 60_000, maxDeadlineWindowSec: 900, maxGas: 2_000_000n, maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50, maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600 };

function validInput() {
  const pitch = { pitchId: "pitch-1234", action: { kind: "swap" as const, to: "USDC" as const, amountTinybar: 100n }, thesis: "thesis" };
  const body: ScheduledSwapBody = { scheduleId: "0.0.123", payerAccountId: config.treasuryAccountId, contractEvmAddress: config.routerEvmAddress, functionSelector: config.swapSelector, path: [config.whbarEvmAddress, config.tokenEvmAddress.USDC], recipientEvmAddress: config.treasuryEvmAddress, payableTinybar: 100n, maxTransactionFeeTinybar: 100_000_000n, amountOutMin: 980n, deadlineSec: 1700n, gas: 1_000_000n, scheduleMemo: pitch.pitchId, expirationSec: 1050n, waitForExpiry: false, strictDecode: true };
  return { pitch, body, quote: { amountInTinybar: 100n, to: "USDC" as const, amountOut: 1_000n, fetchedAtMs: 999_500 }, peg: { spotAmountIn: 1_000_000n, spotAmountOut: 1_000_000n, decimalsIn: 6, decimalsOut: 6, twapTick: 0, twapToken0IsUsdc: true, fetchedAtMs: 999_500 }, config };
}

function fixture() {
  const input = validInput();
  const body = input.body as ScheduledSwapBody;
  const calls: string[] = [];
  let records: PriorDecision[] = [];
  let schedule: MirrorSchedule | null = { scheduleId: body.scheduleId, payerAccountId: body.payerAccountId, creatorAccountId: "0.0.1", memo: body.scheduleMemo, expirationSec: body.expirationSec, waitForExpiry: false, executedTimestamp: null, deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x" };
  let quote = input.quote!;
  let peg = input.peg!;
  const reservations: { scheduleId: string; payableTinybar: bigint; expirationSec: bigint }[] = [];
  const deps: DeliberateDeps = {
    mirror: {
      getSchedule: async () => { calls.push("schedule"); return schedule; },
      listOpenTreasurySchedules: async () => [], treasuryOutflowLast24hTinybar: async () => 0n,
      accountIdByEvmAddress: async () => null, accountKey: async () => null,
    },
    decoder: { decode: () => { calls.push("decode"); return { body }; } },
    dex: { quoteHbarToToken: async () => { calls.push("quote"); return quote; } },
    market: { readPeg: async () => { calls.push("peg"); return peg; }, readStress: async () => ({ ethUsd30mPct: 0, btcEth30mPct: 0, fetchedAtMs: 1_000_000 }) },
    decisions: {
      list: async () => records,
      markInflight: async (pitchId, scheduleId) => { calls.push("inflight"); if (records.some((r) => r.pitchId === pitchId || r.scheduleId === scheduleId)) throw new Error("duplicate"); records = [...records, { pitchId, scheduleId, status: "inflight" }]; },
      markFinal: async (pitchId, scheduleId) => { calls.push("final"); records = records.map((r) => r.pitchId === pitchId && r.scheduleId === scheduleId ? { ...r, status: "final" as const } : r); if (!records.some((r) => r.pitchId === pitchId && r.scheduleId === scheduleId)) records.push({ pitchId, scheduleId, status: "final" }); },
    },
    outstanding: { reserve: async (scheduleId, payableTinybar, expirationSec) => { calls.push("reserve"); reservations.push({ scheduleId, payableTinybar, expirationSec }); }, ownOutstandingSignedTinybar: async () => { calls.push("outstanding"); return reservations.reduce((sum, r) => sum + r.payableTinybar, 0n); } },
    llm: { complete: async () => { calls.push("llm"); return yes; } },
    verdicts: { publish: async () => { calls.push("publish"); } },
    signer: { scheduleSign: async () => { calls.push("sign"); return { status: "SUCCESS" }; } },
    clock: { nowMs: () => 1_000_000 }, config: input.config as PolicyConfig, proposerAccountId: "0.0.1", agent: "agent", persona: "system", sleep: async () => {},
  };
  return { input, body, calls, deps, records: () => records, setRecords: (next: PriorDecision[]) => { records = next; }, setSchedule: (next: MirrorSchedule | null) => { schedule = next; }, setQuote: (next: typeof quote) => { quote = next; }, setPeg: (next: typeof peg) => { peg = next; }, reservations };
}

describe("Deliberate", () => {
  it("publishes a valid yes before signing and finalizes it", async () => {
    const f = fixture(); const result = await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) });
    expect(result).toMatchObject({ vote: "yes", signed: true });
    expect(f.calls.indexOf("publish")).toBeLessThan(f.calls.indexOf("sign"));
    expect(f.records()).toEqual([{ pitchId: f.input.pitch.pitchId, scheduleId: f.body.scheduleId, status: "final" }]);
  });
  it("wiring mutant: removing decoder call makes this recipient-tamper test red", async () => {
    const f = fixture(); f.body.recipientEvmAddress = "0x9999999999999999999999999999999999999999";
    const result = await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) });
    expect(result.violations).toContain("RECIPIENT"); expect(f.calls).not.toContain("llm"); expect(f.calls).not.toContain("sign"); expect(f.calls).toContain("publish");
  });
  it("wiring mutant: removing evaluatePolicy makes this recipient-tamper refusal test red", async () => {
    const f = fixture(); f.body.recipientEvmAddress = "0x9999999999999999999999999999999999999999";
    const result = await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) });
    expect(result.vote).toBe("no"); expect(f.calls).not.toContain("llm"); expect(f.calls).not.toContain("sign");
  });
  it("wiring mutant: removing peg read makes the depeg refusal test red", async () => {
    const f = fixture(); f.setPeg({ ...validInput().peg!, spotAmountOut: 1_010_000n });
    const result = await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) });
    expect(result.vote).toBe("no"); expect(f.calls).not.toContain("sign");
  });
  it("wiring mutant: removing decide call makes stale fresh quote test red", async () => {
    const f = fixture(); let quoteCalls = 0;
    f.deps.dex.quoteHbarToToken = async () => { quoteCalls += 1; return quoteCalls === 1 ? validInput().quote! : { ...validInput().quote!, fetchedAtMs: 900_000 }; };
    const result = await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) });
    expect(result.vote).toBe("no"); expect(f.calls).not.toContain("sign");
  });
  it("does not sign null or prose LLM responses", async () => {
    for (const text of [null, "yes, do it"]) { const f = fixture(); f.deps.llm.complete = async () => text; const result = await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) }); expect(result.vote).toBe("no"); expect(f.calls).not.toContain("sign"); }
  });
  it("does not sign if publishing fails", async () => {
    const f = fixture(); f.deps.verdicts.publish = async () => { throw new Error("receipt failed"); };
    await expect(new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) })).rejects.toThrow("receipt failed"); expect(f.calls).not.toContain("sign");
  });
  it("returns replay before any side effect after a final decision", async () => {
    const f = fixture(); f.setRecords([{ pitchId: f.input.pitch.pitchId, scheduleId: f.body.scheduleId, status: "final" }]);
    await expect(new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) })).resolves.toMatchObject({ violations: ["REPLAY"] }); expect(f.calls).toEqual([]);
  });
  it("restart after markInflight refuses replay without calling LLM", async () => {
    const f = fixture(); f.setRecords([{ pitchId: f.input.pitch.pitchId, scheduleId: f.body.scheduleId, status: "inflight" }]);
    await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) }); expect(f.calls).not.toContain("llm"); expect(f.calls).not.toContain("sign");
  });
  it("reserves before publish and sign and never removes a failed-sign reservation", async () => {
    const f = fixture(); f.deps.signer.scheduleSign = async () => { f.calls.push("sign"); return { status: "FAIL_INVALID" }; };
    const result = await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) });
    expect(result.signed).toBe(false); expect(f.calls.indexOf("reserve")).toBeLessThan(f.calls.indexOf("publish")); expect(f.calls.indexOf("publish")).toBeLessThan(f.calls.indexOf("sign")); expect(f.reservations).toHaveLength(1);
  });
  it("does not sign if schedule is deleted after LLM", async () => {
    const f = fixture(); let gets = 0; f.deps.mirror.getSchedule = async () => { gets += 1; return gets === 1 ? { scheduleId: f.body.scheduleId, payerAccountId: f.body.payerAccountId, creatorAccountId: "0.0.1", memo: f.body.scheduleMemo, expirationSec: f.body.expirationSec, waitForExpiry: false, executedTimestamp: null, deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x" } : { scheduleId: f.body.scheduleId, payerAccountId: f.body.payerAccountId, creatorAccountId: "0.0.1", memo: f.body.scheduleMemo, expirationSec: f.body.expirationSec, waitForExpiry: false, executedTimestamp: null, deleted: true, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x" }; };
    const result = await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) }); expect(result.vote).toBe("no"); expect(f.calls).not.toContain("sign");
  });
  it("marks inflight before LLM and reads outstanding for policy", async () => {
    const f = fixture(); await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) }); expect(f.calls.indexOf("inflight")).toBeLessThan(f.calls.indexOf("llm")); expect(f.calls).toContain("outstanding");
  });
  it("wiring mutant: removing outstanding read makes the daily-cap refusal test red", async () => {
    const f = fixture(); f.deps.outstanding.ownOutstandingSignedTinybar = async () => 9_901n;
    const result = await new Deliberate(f.deps).run({ pitch: f.input.pitch, scheduleId: f.body.scheduleId, envelopeBodyHash: bodyHash(f.body) });
    expect(result.violations).toContain("DAILY_CAP"); expect(f.calls).not.toContain("sign");
  });
});
