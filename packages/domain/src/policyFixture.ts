import type { PolicyInput } from "./policy.js";
import { bodyHash } from "./scheduledBody.js";

export const address = (digit: string): string => `0x${digit.repeat(40)}`;
export const config = {
  treasuryAccountId: "0.0.999", treasuryEvmAddress: address("a"), routerEvmAddress: address("b"), swapSelector: "0x7ff36ab5",
  whbarEvmAddress: address("c"), tokenEvmAddress: { USDC: address("d"), SAUCE: address("e") },
  perPitchCapTinybar: 1_000n, dailyCapTinybar: 10_000n, maxSlippageBps: 200, maxQuoteAgeMs: 60_000,
  maxDeadlineWindowSec: 900, maxGas: 2_000_000n, maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50, maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600,
};

export function validInput(): PolicyInput {
  const pitch = { pitchId: "pitch-1234", action: { kind: "swap" as const, to: "USDC" as const, amountTinybar: 100n }, thesis: "thesis" };
  const body = {
    scheduleId: "0.0.123", payerAccountId: config.treasuryAccountId, contractEvmAddress: config.routerEvmAddress, functionSelector: config.swapSelector,
    path: [config.whbarEvmAddress, config.tokenEvmAddress.USDC], recipientEvmAddress: config.treasuryEvmAddress, payableTinybar: 100n,
    maxTransactionFeeTinybar: 100_000_000n, amountOutMin: 980n, deadlineSec: 1700n, gas: 1_000_000n, scheduleMemo: pitch.pitchId, expirationSec: 1050n, waitForExpiry: false, strictDecode: true,
  };
  return {
    pitch, body, envelopeBodyHash: bodyHash(body), quote: { amountInTinybar: 100n, to: "USDC", amountOut: 1_000n, fetchedAtMs: 999_500 },
    peg: { spotAmountIn: 1_000_000n, spotAmountOut: 1_000_000n, decimalsIn: 6, decimalsOut: 6, twapTick: 0, twapToken0IsUsdc: true, fetchedAtMs: 999_500 },
    executedLast24hTinybar: 0n, ownOutstandingSignedTinybar: 0n, otherOpenSchedules: 0, priorDecisions: [], nowMs: 1_000_000, config,
  };
}
