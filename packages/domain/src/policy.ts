import type { Pitch, SwapTarget } from "./action.js";
import { pegCheck, type PegReading } from "./peg.js";
import { bodyHash, normalizeEvmAddress, normalizeSelector, type ScheduledSwapBody } from "./scheduledBody.js";

export type PolicyConfig = {
  treasuryAccountId: string;
  treasuryEvmAddress: string;
  routerEvmAddress: string;
  swapSelector: string;
  whbarEvmAddress: string;
  tokenEvmAddress: Record<SwapTarget, string>;
  perPitchCapTinybar: bigint;
  dailyCapTinybar: bigint;
  maxSlippageBps: number;
  maxQuoteAgeMs: number;
  maxDeadlineWindowSec: number;
  maxGas: bigint;
  maxPegDeviationBps: number;
  maxPegAgeMs: number;
  maxScheduleLifetimeSec: number;
};

export type ViolationCode =
  | "PAYER" | "CONTRACT" | "SELECTOR" | "PATH" | "RECIPIENT" | "AMOUNT_MISMATCH"
  | "PER_PITCH_CAP" | "DAILY_CAP" | "OPEN_SCHEDULE" | "REPLAY" | "QUOTE_MISSING"
  | "QUOTE_STALE" | "MIN_OUT" | "DEADLINE" | "GAS" | "MEMO" | "EXPIRY" | "ENCODING"
  | "BODY_HASH" | "PEG";

export type Violation = { code: ViolationCode; detail: string };
export type PolicyResult = { ok: boolean; violations: Violation[] };
export type PolicyInput = {
  pitch: Pitch;
  body: ScheduledSwapBody;
  envelopeBodyHash: string;
  quote: { amountInTinybar: bigint; to: SwapTarget; amountOut: bigint; fetchedAtMs: number } | null;
  peg: PegReading | null;
  executedLast24hTinybar: bigint;
  ownOutstandingSignedTinybar: bigint;
  otherOpenSchedules: number;
  priorDecisions: { pitchId: string; scheduleId: string }[];
  nowMs: number;
  config: PolicyConfig;
};

function sameAddress(left: string, right: string): boolean {
  const normalizedLeft = normalizeEvmAddress(left);
  const normalizedRight = normalizeEvmAddress(right);
  return normalizedLeft !== null && normalizedLeft === normalizedRight;
}

function sameSelector(left: string, right: string): boolean {
  const normalizedLeft = normalizeSelector(left);
  const normalizedRight = normalizeSelector(right);
  return normalizedLeft !== null && normalizedLeft === normalizedRight;
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator;
}

/**
 * Proposers normally use about 50 bps while signers accept 200 bps. The gap lets
 * an honest proposal survive normal quote drift between proposal and signing.
 */
export function proposerMinOut(quoteAmountOut: bigint, proposerSlippageBps: number): bigint {
  return quoteAmountOut * BigInt(10_000 - proposerSlippageBps) / 10_000n;
}

/** Evaluates every independent signer refusal; failures are collected, not short-circuited. */
export function evaluatePolicy(input: PolicyInput): PolicyResult {
  const { body, pitch, config, quote, peg } = input;
  const violations: Violation[] = [];
  const reject = (code: ViolationCode, detail: string): void => { violations.push({ code, detail }); };
  const now = BigInt(input.nowMs);

  if (body.payerAccountId !== config.treasuryAccountId) reject("PAYER", "payer is not treasury");
  if (!sameAddress(body.contractEvmAddress, config.routerEvmAddress)) reject("CONTRACT", "contract is not router");
  if (!sameSelector(body.functionSelector, config.swapSelector)) reject("SELECTOR", "selector is not swap selector");
  if (
    body.path.length !== 2 ||
    !sameAddress(body.path[0] ?? "", config.whbarEvmAddress) ||
    !sameAddress(body.path[1] ?? "", config.tokenEvmAddress[pitch.action.to])
  ) reject("PATH", "path is not WHBAR to requested token");
  if (!sameAddress(body.recipientEvmAddress, config.treasuryEvmAddress)) reject("RECIPIENT", "recipient is not treasury");
  if (body.payableTinybar !== pitch.action.amountTinybar || body.payableTinybar <= 0n) reject("AMOUNT_MISMATCH", "payable differs from pitch or is non-positive");
  if (body.payableTinybar > config.perPitchCapTinybar) reject("PER_PITCH_CAP", "payable exceeds per-pitch cap");
  if (input.executedLast24hTinybar + input.ownOutstandingSignedTinybar + body.payableTinybar > config.dailyCapTinybar) reject("DAILY_CAP", "rolling 24 hour cap exceeded");
  if (input.otherOpenSchedules > 0) reject("OPEN_SCHEDULE", "another treasury schedule is open");
  if (input.priorDecisions.some((decision) => decision.pitchId === pitch.pitchId || decision.scheduleId === body.scheduleId)) reject("REPLAY", "pitch or schedule was decided before");

  const quoteMissing = quote === null || quote.amountOut <= 0n || quote.amountInTinybar !== body.payableTinybar || quote.to !== pitch.action.to;
  if (quoteMissing) reject("QUOTE_MISSING", "quote is absent, invalid or does not match the body");
  if (quote !== null && (quote.fetchedAtMs > input.nowMs || input.nowMs - quote.fetchedAtMs > config.maxQuoteAgeMs)) reject("QUOTE_STALE", "quote is outside its permitted age");
  if (body.amountOutMin <= 0n || (quote !== null && body.amountOutMin < ceilDiv(quote.amountOut * BigInt(10_000 - config.maxSlippageBps), 10_000n))) {
    reject("MIN_OUT", "minimum output is too low");
  }
  if (body.deadlineSec * 1000n <= now || body.deadlineSec * 1000n > now + BigInt(config.maxDeadlineWindowSec) * 1000n) reject("DEADLINE", "deadline is outside permitted window");
  if (body.gas <= 0n || body.gas > config.maxGas) reject("GAS", "gas is outside permitted bounds");
  if (body.scheduleMemo !== pitch.pitchId) reject("MEMO", "schedule memo is not pitch id");
  if (body.waitForExpiry || body.expirationSec * 1000n <= now || body.expirationSec * 1000n > now + BigInt(config.maxScheduleLifetimeSec) * 1000n) reject("EXPIRY", "schedule expiry is unsafe");
  if (!body.strictDecode) reject("ENCODING", "decoded fields do not exactly reproduce calldata");
  if (input.envelopeBodyHash.length === 0 || input.envelopeBodyHash.toLowerCase() !== bodyHash(body)) reject("BODY_HASH", "envelope body hash does not match decoded body");
  if (pitch.action.to === "USDC") {
    if (
      peg === null ||
      peg.fetchedAtMs > input.nowMs ||
      input.nowMs - peg.fetchedAtMs > config.maxPegAgeMs ||
      !pegCheck(peg, config.maxPegDeviationBps).ok
    ) reject("PEG", "USDC peg is missing, stale or outside the guard");
  }
  return { ok: violations.length === 0, violations };
}
