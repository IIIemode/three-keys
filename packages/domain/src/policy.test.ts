import { describe, expect, it } from "vitest";
import { evaluatePolicy, proposerMinOut } from "./policy.js";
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
    ["REPLAY", (i: PolicyInput) => { i.priorDecisions = [{ pitchId: i.pitch.pitchId, scheduleId: "other" }]; }],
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
  it("allows minOut exactly at its signer minimum", () => expect(evaluatePolicy(validInput()).ok).toBe(true));
  it("rejects minOut one unit below its signer minimum", () => { const i = validInput(); i.body.amountOutMin = 979n; rehash(i); expectOnly(i, "MIN_OUT"); });
  it("compares mixed-case EVM addresses case-insensitively", () => { const i = validInput(); i.body.contractEvmAddress = i.body.contractEvmAddress.toUpperCase().replace("0X", "0x"); i.body.path = i.body.path.map((p) => p.toUpperCase().replace("0X", "0x")); i.body.recipientEvmAddress = i.body.recipientEvmAddress.toUpperCase().replace("0X", "0x"); rehash(i); expect(evaluatePolicy(i).ok).toBe(true); });
  it("compares mixed-case selectors case-insensitively", () => { const i = validInput(); i.body.functionSelector = "0x7FF36AB5"; rehash(i); expect(evaluatePolicy(i).ok).toBe(true); });
  it("fails closed on a malformed EVM contract address", () => { const i = validInput(); i.body.contractEvmAddress = "not-an-address"; rehash(i); expectOnly(i, "CONTRACT"); });
  it("compares the envelope hash case-insensitively", () => { const i = validInput(); i.envelopeBodyHash = i.envelopeBodyHash.toUpperCase(); expect(evaluatePolicy(i).ok).toBe(true); });
  it("does not require a peg reading for SAUCE", () => { const i = validInput(); i.pitch.action.to = "SAUCE"; i.body.path[1] = config.tokenEvmAddress.SAUCE; i.quote = { ...i.quote!, to: "SAUCE" }; i.peg = null; rehash(i); expect(evaluatePolicy(i).ok).toBe(true); });
  it("rejects a USDC peg one percent away", () => { const i = validInput(); i.peg = { ...i.peg!, spotAmountOut: 1_010_000n }; expectOnly(i, "PEG"); });
  it("allows a USDC peg exactly at half percent", () => { const i = validInput(); i.peg = { ...i.peg!, spotAmountOut: 1_005_000n }; expect(evaluatePolicy(i).ok).toBe(true); });
  it("rejects replay by schedule id", () => { const i = validInput(); i.priorDecisions = [{ pitchId: "other", scheduleId: i.body.scheduleId }]; expectOnly(i, "REPLAY"); });
  it("rejects expiry when already expired", () => { const i = validInput(); i.body.expirationSec = 1_000n; rehash(i); expectOnly(i, "EXPIRY"); });
  it("rejects expiry beyond maximum lifetime", () => { const i = validInput(); i.body.expirationSec = 1_601n; rehash(i); expectOnly(i, "EXPIRY"); });
  it("rejects a zero-output quote", () => { const i = validInput(); i.quote = { ...i.quote!, amountOut: 0n }; expectOnly(i, "QUOTE_MISSING"); });
  it("rejects a quote for another amount", () => { const i = validInput(); i.quote = { ...i.quote!, amountInTinybar: 99n }; expectOnly(i, "QUOTE_MISSING"); });
  it("rejects a quote for another target", () => { const i = validInput(); i.quote = { ...i.quote!, to: "SAUCE" }; expectOnly(i, "QUOTE_MISSING"); });
  it("rejects a stale peg", () => { const i = validInput(); i.peg = { ...i.peg!, fetchedAtMs: 879_999 }; expectOnly(i, "PEG"); });
  it("allows a proposer minOut at 50 bps against a signer quote one percent higher", () => {
    const i = validInput(); i.quote = { ...i.quote!, amountOut: 1_010n }; i.body.amountOutMin = proposerMinOut(1_000n, 50); rehash(i); expect(evaluatePolicy(i).ok).toBe(true);
  });
});
