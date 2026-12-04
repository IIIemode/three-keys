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
  maxTxFeeTinybar: bigint;
  maxPegDeviationBps: number;
  maxPegAgeMs: number;
  maxScheduleLifetimeSec: number;
};

export type ViolationCode =
  | "PAYER" | "CONTRACT" | "SELECTOR" | "PATH" | "RECIPIENT" | "AMOUNT_MISMATCH"
  | "PER_PITCH_CAP" | "DAILY_CAP" | "OPEN_SCHEDULE" | "REPLAY" | "QUOTE_MISSING"
  | "QUOTE_STALE" | "MIN_OUT" | "DEADLINE" | "GAS" | "MEMO" | "EXPIRY" | "ENCODING"
  | "BODY_HASH" | "PEG" | "CLOCK" | "FEE";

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
  priorDecisions: { pitchId: string; scheduleId: string; status: "inflight" | "final" }[];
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
 * Validates static policy configuration before a worker starts. Workers must
 * refuse to run when this returns any errors; evaluatePolicy assumes startup
 * validation has already succeeded.
 */
export const SPEC_MAX_SLIPPAGE_BPS = 200;
export const SPEC_MAX_QUOTE_AGE_MS = 60_000;
export const SPEC_MAX_PEG_DEVIATION_BPS = 50;

export function validatePolicyConfig(config: PolicyConfig): string[] {
  const errors: string[] = [];
  const bps = ["maxSlippageBps", "maxPegDeviationBps"] as const;
  for (const key of bps) {
    if (!Number.isInteger(config[key]) || config[key] < 0 || config[key] >= 10_000) errors.push(`${key} must be an integer in [0, 10000)`);
  }
  const durations = ["maxQuoteAgeMs", "maxDeadlineWindowSec", "maxPegAgeMs", "maxScheduleLifetimeSec"] as const;
  for (const key of durations) {
    if (!Number.isSafeInteger(config[key]) || config[key] <= 0) errors.push(`${key} must be a positive safe integer`);
  }
  const positive = ["perPitchCapTinybar", "dailyCapTinybar", "maxGas", "maxTxFeeTinybar"] as const;
  for (const key of positive) {
    if (config[key] <= 0n) errors.push(`${key} must be positive`);
  }
  const addresses: [string, string][] = [
    ["treasuryEvmAddress", config.treasuryEvmAddress], ["routerEvmAddress", config.routerEvmAddress],
    ["whbarEvmAddress", config.whbarEvmAddress], ["tokenEvmAddress.USDC", config.tokenEvmAddress.USDC],
    ["tokenEvmAddress.SAUCE", config.tokenEvmAddress.SAUCE],
  ];
  for (const [name, value] of addresses) if (normalizeEvmAddress(value) === null) errors.push(`${name} must be an EVM address`);
  const whbar = normalizeEvmAddress(config.whbarEvmAddress);
  for (const target of ["USDC", "SAUCE"] as const) {
    if (whbar !== null && normalizeEvmAddress(config.tokenEvmAddress[target]) === whbar) errors.push(`tokenEvmAddress.${target} must differ from whbarEvmAddress`);
  }
  const usdc = normalizeEvmAddress(config.tokenEvmAddress.USDC);
  if (usdc !== null && usdc === normalizeEvmAddress(config.tokenEvmAddress.SAUCE)) errors.push("tokenEvmAddress.USDC must differ from tokenEvmAddress.SAUCE");
  // Spec section 5 ceilings: a looser worker config would make the README claims false for that agent.
  if (config.maxSlippageBps > SPEC_MAX_SLIPPAGE_BPS) errors.push(`maxSlippageBps must be <= ${SPEC_MAX_SLIPPAGE_BPS}`);
  if (config.maxQuoteAgeMs > SPEC_MAX_QUOTE_AGE_MS) errors.push(`maxQuoteAgeMs must be <= ${SPEC_MAX_QUOTE_AGE_MS}`);
  if (config.maxPegDeviationBps > SPEC_MAX_PEG_DEVIATION_BPS) errors.push(`maxPegDeviationBps must be <= ${SPEC_MAX_PEG_DEVIATION_BPS}`);
  return errors;
}

/**
 * Proposers normally use about 50 bps while signers accept 200 bps. The gap lets
 * an honest proposal survive normal quote drift between proposal and signing.
 */
export function proposerMinOut(quoteAmountOut: bigint, proposerSlippageBps: number): bigint {
  return quoteAmountOut * BigInt(10_000 - proposerSlippageBps) / 10_000n;
}

/** Rolling 24 h headroom left before a new pitch, by the same terms as the DAILY_CAP check; never negative. Shown to the LLM only, the check itself stays in evaluatePolicy. */
export function dailyCapRemainingTinybar(dailyCapTinybar: bigint, executedLast24hTinybar: bigint, ownOutstandingSignedTinybar: bigint): bigint {
  const left = dailyCapTinybar - executedLast24hTinybar - ownOutstandingSignedTinybar;
  return left > 0n ? left : 0n;
}

/** 150000000n -> "1.5", 200000000n -> "2": exact decimal HBAR, no float rounding. */
export function formatHbar(tinybar: bigint): string {
  const sign = tinybar < 0n ? "-" : ""; const abs = tinybar < 0n ? -tinybar : tinybar;
  const fraction = (abs % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${sign}${abs / 100_000_000n}${fraction === "" ? "" : `.${fraction}`}`;
}

/** Evaluates every independent signer refusal; failures are collected, not short-circuited. */
export function evaluatePolicy(input: PolicyInput): PolicyResult {
  const { body, pitch, config, quote, peg } = input;
  const violations: Violation[] = [];
  const reject = (code: ViolationCode, detail: string): void => { violations.push({ code, detail }); };
  const validClock = Number.isSafeInteger(input.nowMs);
  const now = validClock ? BigInt(input.nowMs) : 0n;

  if (!validClock) reject("CLOCK", "nowMs must be a safe integer");

  if (body.payerAccountId !== config.treasuryAccountId) reject("PAYER", "payer is not treasury");
  if (!sameAddress(body.contractEvmAddress, config.routerEvmAddress)) reject("CONTRACT", "contract is not router");
  if (!sameSelector(body.functionSelector, config.swapSelector)) reject("SELECTOR", "selector is not swap selector");
  if (
    !Array.isArray(body.path) ||
    body.path.length !== 2 ||
    !sameAddress(body.path[0] ?? "", config.whbarEvmAddress) ||
    !sameAddress(body.path[1] ?? "", config.tokenEvmAddress[pitch.action.to])
  ) reject("PATH", "path is not WHBAR to requested token");
  if (!sameAddress(body.recipientEvmAddress, config.treasuryEvmAddress)) reject("RECIPIENT", "recipient is not treasury");
  if (body.payableTinybar !== pitch.action.amountTinybar || body.payableTinybar <= 0n) reject("AMOUNT_MISMATCH", "payable differs from pitch or is non-positive");
  if (body.payableTinybar > config.perPitchCapTinybar) reject("PER_PITCH_CAP", "payable exceeds per-pitch cap");
  if (input.executedLast24hTinybar < 0n) reject("DAILY_CAP", "executedLast24hTinybar is negative");
  if (input.ownOutstandingSignedTinybar < 0n) reject("DAILY_CAP", "ownOutstandingSignedTinybar is negative");
  if (input.executedLast24hTinybar + input.ownOutstandingSignedTinybar + body.payableTinybar > config.dailyCapTinybar) reject("DAILY_CAP", "rolling 24 hour cap exceeded");
  if (!Number.isSafeInteger(input.otherOpenSchedules) || input.otherOpenSchedules !== 0) reject("OPEN_SCHEDULE", "otherOpenSchedules must be zero");
  if (input.priorDecisions.some((decision) => decision.pitchId === pitch.pitchId || decision.scheduleId === body.scheduleId)) reject("REPLAY", "pitch or schedule was decided before");

  const quoteMissing = quote === null || quote.amountOut <= 0n || quote.amountInTinybar !== body.payableTinybar || quote.to !== pitch.action.to;
  if (quoteMissing) reject("QUOTE_MISSING", "quote is absent, invalid or does not match the body");
  if (quote !== null && (!Number.isSafeInteger(quote.fetchedAtMs) || (validClock && (quote.fetchedAtMs > input.nowMs || input.nowMs - quote.fetchedAtMs > config.maxQuoteAgeMs)))) reject("QUOTE_STALE", "quote is outside its permitted age");
  if (body.amountOutMin <= 0n || (quote !== null && body.amountOutMin < ceilDiv(quote.amountOut * BigInt(10_000 - config.maxSlippageBps), 10_000n))) {
    reject("MIN_OUT", "minimum output is too low");
  }
  if (validClock && (body.deadlineSec * 1000n <= now || body.deadlineSec * 1000n > now + BigInt(config.maxDeadlineWindowSec) * 1000n || body.deadlineSec < body.expirationSec)) reject("DEADLINE", "deadline is outside permitted window or earlier than schedule expiry");
  if (body.gas <= 0n || body.gas > config.maxGas) reject("GAS", "gas is outside permitted bounds");
  if (body.maxTransactionFeeTinybar <= 0n || body.maxTransactionFeeTinybar > config.maxTxFeeTinybar) reject("FEE", "maximum transaction fee is outside permitted bounds");
  if (body.scheduleMemo !== pitch.pitchId) reject("MEMO", "schedule memo is not pitch id");
  if (body.waitForExpiry || (validClock && (body.expirationSec * 1000n <= now || body.expirationSec * 1000n > now + BigInt(config.maxScheduleLifetimeSec) * 1000n))) reject("EXPIRY", "schedule expiry is unsafe");
  if (!body.strictDecode) reject("ENCODING", "decoded fields do not exactly reproduce calldata");
  if (input.envelopeBodyHash.length === 0 || input.envelopeBodyHash.toLowerCase() !== bodyHash(body)) reject("BODY_HASH", "envelope body hash does not match decoded body");
  if (pitch.action.to === "USDC") {
    if (
      peg === null ||
      !Number.isSafeInteger(peg.fetchedAtMs) ||
      (validClock && (peg.fetchedAtMs > input.nowMs || input.nowMs - peg.fetchedAtMs > config.maxPegAgeMs)) ||
      !pegCheck(peg, config.maxPegDeviationBps).ok
    ) reject("PEG", "USDC peg is missing, stale or outside the guard");
  }
  return { ok: violations.length === 0, violations };
}

/** Seconds past a schedule's expiry during which the proposer and every agent still count its value against the daily cap. */
export const RESERVATION_GRACE_SEC = 60;
/** Whether a reservation for a schedule expiring at `expirationSec` still counts at `nowSec`: its last counted second is expiry + grace. One rule for the proposer, the agents and the public limit panel. */
export function reservationHeld(expirationSec: bigint, nowSec: bigint): boolean { return nowSec <= expirationSec + BigInt(RESERVATION_GRACE_SEC); }
