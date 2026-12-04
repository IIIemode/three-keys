import { describe, expect, it } from "vitest";
import { dailyCapRemainingTinybar, evaluatePolicy, formatHbar, proposerMinOut, reservationHeld, validatePolicyConfig } from "./policy.js";
import { bodyHash } from "./scheduledBody.js";
import { address, config, validInput } from "./policyFixture.js";
import type { PolicyInput } from "./policy.js";

function rehash(input: PolicyInput): void { input.envelopeBodyHash = bodyHash(input.body); }
function expectOnly(input: PolicyInput, code: string): void { expect(evaluatePolicy(input).violations.map((v) => v.code)).toEqual([code]); }

describe("evaluatePolicy", () => {
  it("allows one fully verified scheduled swap", () => expect(evaluatePolicy(validInput())).toEqual({ ok: true, violations: [] }));

  it.each([
    ["PAYER", (i: PolicyInput) => { i.body.payerAccountId = "0.0.1"; rehash(i); }],
    ["CONTRACT", (i: PolicyInput) => { i.body.contractEvmAddress = address("9"); rehash(i); }],
    ["SELECTOR", (i: PolicyInput) => { i.body.functionSelector = "0x12345678"; rehash(i); }],
    ["PATH", (i: PolicyInput) => { i.body.path = [config.whbarEvmAddress, address("9")]; rehash(i); }],
    ["RECIPIENT", (i: PolicyInput) => { i.body.recipientEvmAddress = address("9"); rehash(i); }],
    ["AMOUNT_MISMATCH", (i: PolicyInput) => { i.body.payableTinybar = 101n; i.quote = { ...i.quote!, amountInTinybar: 101n }; rehash(i); }],
    ["PER_PITCH_CAP", (i: PolicyInput) => { i.body.payableTinybar = 1_001n; i.pitch.action.amountTinybar = 1_001n; i.quote = { ...i.quote!, amountInTinybar: 1_001n }; rehash(i); }],
    ["DAILY_CAP", (i: PolicyInput) => { i.executedLast24hTinybar = 9_901n; }],
    ["OPEN_SCHEDULE", (i: PolicyInput) => { i.otherOpenSchedules = 1; }],
    ["REPLAY", (i: PolicyInput) => { i.priorDecisions = [{ pitchId: i.pitch.pitchId, scheduleId: "other", status: "final" }]; }],
    ["QUOTE_MISSING", (i: PolicyInput) => { i.quote = null; }],
    ["QUOTE_STALE", (i: PolicyInput) => { i.quote = { ...i.quote!, fetchedAtMs: 939_999 }; }],
    ["MIN_OUT", (i: PolicyInput) => { i.body.amountOutMin = 979n; rehash(i); }],
    ["DEADLINE", (i: PolicyInput) => { i.body.deadlineSec = 1_000n; rehash(i); }],
    ["GAS", (i: PolicyInput) => { i.body.gas = 0n; rehash(i); }],
    ["MEMO", (i: PolicyInput) => { i.body.scheduleMemo = "other"; rehash(i); }],
    ["EXPIRY", (i: PolicyInput) => { i.body.waitForExpiry = true; rehash(i); }],
    ["ENCODING", (i: PolicyInput) => { i.body.strictDecode = false; rehash(i); }],
    ["BODY_HASH", (i: PolicyInput) => { i.envelopeBodyHash = "not-a-hash"; }],
    ["PEG", (i: PolicyInput) => { i.peg = null; }],
  ])("protects %s", (code, mutate) => { const input = validInput(); mutate(input); expectOnly(input, code); });

  it("collects independent violations instead of short-circuiting", () => {
    const input = validInput(); input.body.payerAccountId = "0.0.1"; input.body.gas = 0n; input.body.scheduleMemo = "other"; rehash(input);
    expect(evaluatePolicy(input).violations.map((v) => v.code)).toEqual(["PAYER", "GAS", "MEMO"]);
  });

  it("allows an amount exactly at the per-pitch cap", () => { const i = validInput(); i.body.payableTinybar = 1_000n; i.pitch.action.amountTinybar = 1_000n; i.quote = { ...i.quote!, amountInTinybar: 1_000n }; rehash(i); expect(evaluatePolicy(i).ok).toBe(true); });
  it("rejects cap plus one", () => { const i = validInput(); i.body.payableTinybar = 1_001n; i.pitch.action.amountTinybar = 1_001n; i.quote = { ...i.quote!, amountInTinybar: 1_001n }; rehash(i); expectOnly(i, "PER_PITCH_CAP"); });
  it("allows spent plus amount exactly at the daily cap", () => { const i = validInput(); i.executedLast24hTinybar = 9_900n; expect(evaluatePolicy(i).ok).toBe(true); });
  it("counts own outstanding signed amount in the daily cap", () => { const i = validInput(); i.executedLast24hTinybar = 9_850n; i.ownOutstandingSignedTinybar = 51n; expectOnly(i, "DAILY_CAP"); });
  it("allows a quote exactly at max age", () => { const i = validInput(); i.quote = { ...i.quote!, fetchedAtMs: 940_000 }; expect(evaluatePolicy(i).ok).toBe(true); });
  it("rejects a quote one millisecond beyond max age", () => { const i = validInput(); i.quote = { ...i.quote!, fetchedAtMs: 939_999 }; expectOnly(i, "QUOTE_STALE"); });
  it("rejects a quote timestamp in the future", () => { const i = validInput(); i.quote = { ...i.quote!, fetchedAtMs: 1_000_001 }; expectOnly(i, "QUOTE_STALE"); });
  it.each([Number.NaN, Number.POSITIVE_INFINITY, 999_500.5])("rejects a non-safe-integer quote timestamp", (fetchedAtMs) => {
    const i = validInput(); i.quote = { ...i.quote!, fetchedAtMs }; expectOnly(i, "QUOTE_STALE");
  });
  it("allows minOut exactly at its signer minimum", () => expect(evaluatePolicy(validInput()).ok).toBe(true));
  it("rejects minOut one unit below its signer minimum", () => { const i = validInput(); i.body.amountOutMin = 979n; rehash(i); expectOnly(i, "MIN_OUT"); });
  it("uses ceiling division for the signer minimum output", () => {
    const i = validInput(); i.quote = { ...i.quote!, amountOut: 1_001n }; i.body.amountOutMin = 981n; rehash(i); expect(evaluatePolicy(i).ok).toBe(true);
    i.body.amountOutMin = 980n; rehash(i); expectOnly(i, "MIN_OUT");
  });
  it("compares mixed-case EVM addresses case-insensitively", () => { const i = validInput(); i.body.contractEvmAddress = i.body.contractEvmAddress.toUpperCase().replace("0X", "0x"); i.body.path = i.body.path.map((p) => p.toUpperCase().replace("0X", "0x")); i.body.recipientEvmAddress = i.body.recipientEvmAddress.toUpperCase().replace("0X", "0x"); rehash(i); expect(evaluatePolicy(i).ok).toBe(true); });
  it("compares mixed-case selectors case-insensitively", () => { const i = validInput(); i.body.functionSelector = "0x7FF36AB5"; rehash(i); expect(evaluatePolicy(i).ok).toBe(true); });
  it("fails closed on a malformed EVM contract address", () => { const i = validInput(); i.body.contractEvmAddress = "not-an-address"; rehash(i); expectOnly(i, "CONTRACT"); });
  it("fails closed when both router addresses are the same malformed value", () => {
    const i = validInput(); i.config = { ...i.config, routerEvmAddress: "not-an-address" }; i.body.contractEvmAddress = "not-an-address"; rehash(i); expectOnly(i, "CONTRACT");
  });
  it("fails closed on a malformed recipient address", () => { const i = validInput(); i.body.recipientEvmAddress = "not-an-address"; rehash(i); expectOnly(i, "RECIPIENT"); });
  it("fails closed on a malformed path address", () => { const i = validInput(); i.body.path[0] = "not-an-address"; rehash(i); expectOnly(i, "PATH"); });
  it("rejects a deadline earlier than the schedule expiry", () => { const i = validInput(); i.body.deadlineSec = i.body.expirationSec - 1n; rehash(i); expectOnly(i, "DEADLINE"); });
  it("rejects USDC below the peg by spot (990000 per 1000000)", () => { const i = validInput(); i.peg = { ...i.peg!, spotAmountOut: 990_000n }; expectOnly(i, "PEG"); });
  it("rejects USDC below the peg by TWAP (tick -100)", () => { const i = validInput(); i.peg = { ...i.peg!, twapTick: -100 }; expectOnly(i, "PEG"); });
  it("inverts the TWAP when USDC is token1 (tick +100 means USDC below peg)", () => { const i = validInput(); i.peg = { ...i.peg!, twapTick: 100, twapToken0IsUsdc: false }; expectOnly(i, "PEG"); });
  it("accepts a flat TWAP when USDC is token1", () => { const i = validInput(); i.peg = { ...i.peg!, twapTick: 0, twapToken0IsUsdc: false }; expect(evaluatePolicy(i).ok).toBe(true); });
  it("rejects a reversed path", () => { const i = validInput(); i.body.path.reverse(); rehash(i); expectOnly(i, "PATH"); });
  it("rejects a three-hop path that starts with the allowed pair (length check)", () => { const i = validInput(); i.body.path = [config.whbarEvmAddress, config.tokenEvmAddress.USDC, address("f")]; rehash(i); expectOnly(i, "PATH"); });
  it("accepts a maximum transaction fee exactly at the cap", () => { const i = validInput(); i.body.maxTransactionFeeTinybar = config.maxTxFeeTinybar; rehash(i); expect(evaluatePolicy(i).ok).toBe(true); });
  it("rejects a three-hop path ending in the requested token", () => { const i = validInput(); i.body.path = [config.whbarEvmAddress, address("f"), config.tokenEvmAddress.USDC]; rehash(i); expectOnly(i, "PATH"); });
  it("compares the envelope hash case-insensitively", () => { const i = validInput(); i.envelopeBodyHash = i.envelopeBodyHash.toUpperCase(); expect(evaluatePolicy(i).ok).toBe(true); });
  it("does not require a peg reading for SAUCE", () => { const i = validInput(); i.pitch.action.to = "SAUCE"; i.body.path[1] = config.tokenEvmAddress.SAUCE; i.quote = { ...i.quote!, to: "SAUCE" }; i.peg = null; rehash(i); expect(evaluatePolicy(i).ok).toBe(true); });
  it("rejects a USDC peg one percent away", () => { const i = validInput(); i.peg = { ...i.peg!, spotAmountOut: 1_010_000n }; expectOnly(i, "PEG"); });
  it("allows a USDC peg exactly at half percent", () => { const i = validInput(); i.peg = { ...i.peg!, spotAmountOut: 1_005_000n }; expect(evaluatePolicy(i).ok).toBe(true); });
  it("allows an exactly representable USDC peg boundary and rejects one unit beyond it", () => {
    const i = validInput(); i.config = { ...i.config, maxPegDeviationBps: 625 }; i.peg = { ...i.peg!, spotAmountOut: 1_062_500n }; expect(evaluatePolicy(i).ok).toBe(true);
    i.peg = { ...i.peg!, spotAmountOut: 1_062_501n }; expectOnly(i, "PEG");
  });
  it("rejects a USDC peg when its timestamp is in the future", () => { const i = validInput(); i.peg = { ...i.peg!, fetchedAtMs: 1_000_001 }; expectOnly(i, "PEG"); });
  it.each([Number.NaN, Number.POSITIVE_INFINITY, 999_500.5])("rejects a non-safe-integer peg timestamp", (fetchedAtMs) => {
    const i = validInput(); i.peg = { ...i.peg!, fetchedAtMs }; expectOnly(i, "PEG");
  });
  it("rejects a USDC peg when the TWAP is off peg", () => { const i = validInput(); i.peg = { ...i.peg!, twapTick: 100 }; expectOnly(i, "PEG"); });
  it("rejects replay by schedule id", () => { const i = validInput(); i.priorDecisions = [{ pitchId: "other", scheduleId: i.body.scheduleId, status: "inflight" }]; expectOnly(i, "REPLAY"); });
  it("rejects expiry when already expired", () => { const i = validInput(); i.body.expirationSec = 1_000n; rehash(i); expectOnly(i, "EXPIRY"); });
  it("rejects expiry beyond maximum lifetime", () => { const i = validInput(); i.body.expirationSec = 1_601n; rehash(i); expectOnly(i, "EXPIRY"); });
  it("rejects a zero-output quote", () => { const i = validInput(); i.quote = { ...i.quote!, amountOut: 0n }; expectOnly(i, "QUOTE_MISSING"); });
  it("rejects a quote for another amount", () => { const i = validInput(); i.quote = { ...i.quote!, amountInTinybar: 99n }; expectOnly(i, "QUOTE_MISSING"); });
  it("rejects a quote for another target", () => { const i = validInput(); i.quote = { ...i.quote!, to: "SAUCE" }; expectOnly(i, "QUOTE_MISSING"); });
  it("rejects a stale peg", () => { const i = validInput(); i.peg = { ...i.peg!, fetchedAtMs: 879_999 }; expectOnly(i, "PEG"); });
  it("rejects a non-integer or non-finite clock without throwing", () => {
    for (const nowMs of [Number.NaN, Number.POSITIVE_INFINITY, 1_000_000.5]) {
      const i = validInput(); i.nowMs = nowMs; expectOnly(i, "CLOCK");
    }
  });
  it("rejects a non-array path without throwing", () => { const i = validInput(); i.body.path = "not-an-array" as never; rehash(i); expectOnly(i, "PATH"); });
  it.each([
    ["executed amount", (i: PolicyInput) => { i.executedLast24hTinybar = -1n; }, "executedLast24hTinybar is negative"],
    ["outstanding amount", (i: PolicyInput) => { i.ownOutstandingSignedTinybar = -1n; }, "ownOutstandingSignedTinybar is negative"],
  ])("rejects a negative %s in the daily cap", (_name, mutate, detail) => {
    const i = validInput(); mutate(i); const result = evaluatePolicy(i); expect(result.violations).toEqual([{ code: "DAILY_CAP", detail }]);
  });
  it.each([Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY])("requires a safe zero otherOpenSchedules value", (otherOpenSchedules) => {
    const i = validInput(); i.otherOpenSchedules = otherOpenSchedules; expectOnly(i, "OPEN_SCHEDULE");
  });
  it("allows the maximum gas and rejects one tinybar above it", () => {
    const i = validInput(); i.body.gas = i.config.maxGas; rehash(i); expect(evaluatePolicy(i).ok).toBe(true);
    i.body.gas += 1n; rehash(i); expectOnly(i, "GAS");
  });
  it("allows a deadline at the window and rejects one second after it", () => {
    const i = validInput(); i.body.deadlineSec = 1_900n; rehash(i); expect(evaluatePolicy(i).ok).toBe(true);
    i.body.deadlineSec = 1_901n; rehash(i); expectOnly(i, "DEADLINE");
  });
  it.each([
    ["zero", 0n], ["above cap", config.maxTxFeeTinybar + 1n],
  ])("rejects a %s maximum transaction fee", (_name, maxTransactionFeeTinybar) => {
    const i = validInput(); i.body.maxTransactionFeeTinybar = maxTransactionFeeTinybar; rehash(i); expectOnly(i, "FEE");
  });
  it("reads the per-pitch cap from the payable body value", () => {
    const i = validInput(); i.body.payableTinybar = 1_001n; i.quote = { ...i.quote!, amountInTinybar: 1_001n }; rehash(i);
    expect(evaluatePolicy(i).violations.map((v) => v.code)).toEqual(["AMOUNT_MISMATCH", "PER_PITCH_CAP"]);
  });
  it("flags an exact persisted decision during direct policy evaluation", () => {
    const i = validInput(); i.priorDecisions = [{ pitchId: i.pitch.pitchId, scheduleId: i.body.scheduleId, status: "inflight" }]; expectOnly(i, "REPLAY");
  });
  it("allows a proposer minOut at 50 bps against a signer quote one percent higher", () => {
    const i = validInput(); i.quote = { ...i.quote!, amountOut: 1_010n }; i.body.amountOutMin = proposerMinOut(1_000n, 50); rehash(i); expect(evaluatePolicy(i).ok).toBe(true);
  });
});

describe("validatePolicyConfig", () => {
  it("accepts the startup fixture", () => expect(validatePolicyConfig(config)).toEqual([]));
  it("refuses slippage above the spec ceiling of 200 bps", () => expect(validatePolicyConfig({ ...config, maxSlippageBps: 201 })).toEqual(["maxSlippageBps must be <= 200"]));
  it("refuses quote age above the spec ceiling of 60 s", () => expect(validatePolicyConfig({ ...config, maxQuoteAgeMs: 60_001 })).toEqual(["maxQuoteAgeMs must be <= 60000"]));
  it("refuses peg deviation above the spec ceiling of 50 bps", () => expect(validatePolicyConfig({ ...config, maxPegDeviationBps: 51 })).toEqual(["maxPegDeviationBps must be <= 50"]));
  it("refuses identical USDC and SAUCE addresses", () => expect(validatePolicyConfig({ ...config, tokenEvmAddress: { USDC: config.tokenEvmAddress.USDC, SAUCE: config.tokenEvmAddress.USDC } })).toEqual(["tokenEvmAddress.USDC must differ from tokenEvmAddress.SAUCE"]));
  it("reports invalid bounds and addresses", () => {
    const errors = validatePolicyConfig({
      ...config, maxSlippageBps: 10_000, maxPegDeviationBps: 0.5, maxQuoteAgeMs: 0,
      maxDeadlineWindowSec: Number.NaN, maxPegAgeMs: -1, maxScheduleLifetimeSec: Number.POSITIVE_INFINITY,
      perPitchCapTinybar: 0n, dailyCapTinybar: 0n, maxGas: 0n, maxTxFeeTinybar: 0n,
      routerEvmAddress: "bad", whbarEvmAddress: address("f"), tokenEvmAddress: { USDC: address("f"), SAUCE: "bad" },
    });
    expect(errors).toEqual(expect.arrayContaining([
      "maxSlippageBps must be an integer in [0, 10000)", "maxPegDeviationBps must be an integer in [0, 10000)",
      "maxQuoteAgeMs must be a positive safe integer", "perPitchCapTinybar must be positive",
      "routerEvmAddress must be an EVM address", "tokenEvmAddress.USDC must differ from whbarEvmAddress",
    ]));
  });
});

describe("prompt figures", () => {
  it("daily headroom subtracts executed and own outstanding from the cap and never goes negative", () => {
    expect(dailyCapRemainingTinybar(2_000n, 500n, 300n)).toBe(1_200n);
    expect(dailyCapRemainingTinybar(2_000n, 1_900n, 300n)).toBe(0n);
  });
  it("formats tinybar as exact HBAR", () => {
    expect(formatHbar(150_000_000n)).toBe("1.5"); expect(formatHbar(2_000_000_000n)).toBe("20"); expect(formatHbar(1n)).toBe("0.00000001"); expect(formatHbar(0n)).toBe("0");
  });
});

describe("reservationHeld", () => {
  it("counts a reservation through the second expiry + 60 s and not after: one rule for the proposer, the agents and the limit panel", () => {
    expect(reservationHeld(1_000n, 1_060n)).toBe(true);
    expect(reservationHeld(1_000n, 1_061n)).toBe(false);
  });
});
