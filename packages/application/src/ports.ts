import type { PegReading, ScheduledSwapBody, SwapTarget, VerdictPayload } from "@three-keys/domain";

export type MirrorSchedule = {
  scheduleId: string;
  payerAccountId: string;
  creatorAccountId: string;
  memo: string;
  expirationSec: bigint | null;
  waitForExpiry: boolean;
  executedTimestamp: string | null;
  deleted: boolean;
  signaturePublicKeyPrefixes: string[];
  transactionBodyBase64: string;
};

export type TreasuryKey =
  | { kind: "threshold"; threshold: number; keys: string[] }
  | { kind: "single"; key: string };

export type TopicMessage = {
  sequenceNumber: number;
  consensusTimestamp: string;
  payerAccountId: string;
  messageBase64: string;
  chunkTotal: number;
};

export interface MirrorPort {
  getSchedule(scheduleId: string): Promise<MirrorSchedule | null>;
  listOpenTreasurySchedules(treasuryId: string, proposerAccountId: string, nowSec: bigint): Promise<string[]>;
  treasuryOutflowLast24hTinybar(treasuryId: string, nowSec: bigint): Promise<bigint>;
  treasuryBalanceTinybar(treasuryId: string): Promise<bigint>;
  accountIdByEvmAddress(evm: string): Promise<string | null>;
  accountKey(accountId: string): Promise<TreasuryKey | null>;
  topicSubmitKey(topicId: string): Promise<string | null>;
  topicMessagesAfter(topicId: string, afterSeq: number): Promise<TopicMessage[]>;
  topicMessage(topicId: string, sequenceNumber: number): Promise<TopicMessage | null>;
}

export interface DexPort {
  quoteHbarToToken(amountTinybar: bigint, target: SwapTarget): Promise<{
    amountInTinybar: bigint;
    to: SwapTarget;
    amountOut: bigint;
    fetchedAtMs: number;
  }>;
}

export interface MarketDeskPort {
  readPeg(): Promise<PegReading>;
  readStress(): Promise<{ ethUsd30mPct: number; btcEth30mPct: number; fetchedAtMs: number }>;
}

export type CommitteeMember = {
  name: string;
  label: string;
  hederaPubkey: string;
  hederaAccount: string;
  vendor: string;
  model: string;
  agentContext: string;
};

export interface NameServicePort {
  readCommittee(parentName: string): Promise<{
    members: CommitteeMember[];
    treasuryAccountId: string;
    topics: { requests: string; proposals: string; verdicts: string };
  }>;
}

export interface ClockPort {
  nowMs(): number;
}

export interface ScheduleDecoderPort {
  decode(schedule: MirrorSchedule): { body: ScheduledSwapBody } | { error: string };
}

export type StoredVerdict = { bodyHash: string; reasons: string[] };

export type PriorDecision = {
  pitchId: string;
  scheduleId: string;
  status: "inflight" | "final";
  vote: "yes" | "no" | null;
  published: boolean;
  verdict?: StoredVerdict;
  publishAttempts?: number;
  abandoned?: boolean;
};

export interface DecisionStorePort {
  list(): Promise<PriorDecision[]>;
  markInflight(pitchId: string, scheduleId: string): Promise<void>;
  markFinal(pitchId: string, scheduleId: string, vote: "yes" | "no", verdict?: StoredVerdict): Promise<void>;
  markPublishAttempt(pitchId: string, scheduleId: string): Promise<void>;
  markPublished(pitchId: string, scheduleId: string): Promise<void>;
  markAbandoned(pitchId: string, scheduleId: string): Promise<void>;
}

export interface OutstandingPort {
  reserve(scheduleId: string, payableTinybar: bigint, expirationSec: bigint): Promise<void>;
  ownOutstandingSignedTinybar(nowSec: bigint): Promise<bigint>;
}

export interface LlmPort {
  complete(input: { system: string; user: string; visitorId: string }): Promise<string | null>;
}

export interface VerdictTopicPort {
  publish(payload: VerdictPayload): Promise<void>;
}

export interface VerdictHistoryPort {
  recent(limit: number): Promise<unknown[]>;
}

export interface SignerPort {
  scheduleSign(scheduleId: string): Promise<{ status: string }>;
}

export interface CursorStorePort {
  get(): Promise<number>;
  set(sequenceNumber: number): Promise<void>;
}
