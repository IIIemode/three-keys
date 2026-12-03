import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bodyHash, evaluatePolicy, type PolicyConfig } from "@three-keys/domain";
import type { MirrorSchedule } from "@three-keys/application";
import { toScheduledSwapBody } from "./scheduleDecoder.js";
import { HederaProposerLedger, scheduleDeleteReceiptStatus } from "./proposerLedger.js";

const requireFromSdk = createRequire(createRequire(import.meta.url).resolve("@hiero-ledger/sdk"));
const { proto } = requireFromSdk("@hiero-ledger/proto") as { proto: any };
const raw = JSON.parse(readFileSync(new URL("./__fixtures__/schedule-0.0.11716779.json", import.meta.url), "utf8")) as Record<string, any>;

describe("HederaProposerLedger scheduled body", () => {
  it("returns a non-success ScheduleDelete receipt status without SDK validation throwing", async () => {
    const calls: boolean[] = [];
    const response = { getReceiptQuery: () => ({ setValidateStatus: (value: boolean) => { calls.push(value); return { execute: async () => ({ status: { toString: () => "SCHEDULE_ALREADY_DELETED" } }) }; } }) };
    await expect(scheduleDeleteReceiptStatus(response as never, undefined as never)).resolves.toBe("SCHEDULE_ALREADY_DELETED");
    expect(calls).toEqual([false]);
  });
  it("round-trips proposer params through calldata and the real scheduled-body decoder into shared policy", () => {
    const policy: PolicyConfig = { treasuryAccountId: "0.0.11716692", treasuryEvmAddress: "0x0000000000000000000000000000000000b2c854", routerEvmAddress: "0x0000000000000000000000000000000000004b40", swapSelector: "0x7ff36ab5", whbarEvmAddress: "0x0000000000000000000000000000000000003ad2", tokenEvmAddress: { USDC: "0x0000000000000000000000000000000000001549", SAUCE: "0x0000000000000000000000000000000000001549" }, perPitchCapTinybar: 1_000_000_000n, dailyCapTinybar: 10_000_000_000n, maxSlippageBps: 200, maxQuoteAgeMs: 60_000, maxDeadlineWindowSec: 900, maxGas: 300_000n, maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50, maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600 };
    const calldata = new HederaProposerLedger(undefined as never, "0.0.8", undefined as never, "0.0.19264", "0.0.2").buildSwapCalldata({ amountOutMin: 990n, path: [policy.whbarEvmAddress, policy.tokenEvmAddress.USDC], recipient: policy.treasuryEvmAddress, deadlineSec: 1_540n });
    const transaction = proto.SchedulableTransactionBody.decode(Buffer.from(raw.transaction_body, "base64")); transaction.transactionFee = 100_000_000; transaction.contractCall.amount = 100; transaction.contractCall.gas = 300_000; transaction.contractCall.functionParameters = Buffer.from(calldata.slice(2), "hex");
    const schedule: MirrorSchedule = { scheduleId: "0.0.11716779", payerAccountId: policy.treasuryAccountId, creatorAccountId: "0.0.8", memo: "pitch-1234", expirationSec: 1_500n, waitForExpiry: false, executedTimestamp: null, deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: Buffer.from(proto.SchedulableTransactionBody.encode(transaction).finish()).toString("base64") };
    const decoded = toScheduledSwapBody(schedule); if ("error" in decoded) throw new Error(decoded.error);
    expect(evaluatePolicy({ pitch: { pitchId: "pitch-1234", action: { kind: "swap", to: "USDC", amountTinybar: 100n }, thesis: "request evidence" }, body: decoded.body, envelopeBodyHash: bodyHash(decoded.body), quote: { amountInTinybar: 100n, to: "USDC", amountOut: 1_000n, fetchedAtMs: 1_000_000 }, peg: { spotAmountIn: 1_000_000n, spotAmountOut: 1_000_000n, decimalsIn: 6, decimalsOut: 6, twapTick: 0, twapToken0IsUsdc: true, fetchedAtMs: 1_000_000 }, executedLast24hTinybar: 0n, ownOutstandingSignedTinybar: 0n, otherOpenSchedules: 0, priorDecisions: [], nowMs: 1_000_000, config: policy })).toEqual({ ok: true, violations: [] });
  });
});
