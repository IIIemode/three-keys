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
  /** Hex prefixes of the keys that signed the schedule. */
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
  accountBalanceTinybar(accountId: string): Promise<bigint>;
  accountIdByEvmAddress(evm: string): Promise<string | null>;
  accountKey(accountId: string): Promise<TreasuryKey | null>;
  topicSubmitKey(topicId: string): Promise<string | null>;
  topicMessagesAfter(topicId: string, afterSeq: number): Promise<TopicMessage[]>;
  topicMessagesPage(topicId: string, afterSeq: number, limit: number): Promise<TopicMessage[]>;
  latestTopicMessages(topicId: string, limit: number): Promise<TopicMessage[]>;
  topicHeadSequence(topicId: string): Promise<number>;
  topicMessage(topicId: string, sequenceNumber: number): Promise<TopicMessage | null>;
  payerWasCreatedBy(payerAccountId: string, sponsorAccountId: string): Promise<boolean>;
  transactionById(transactionId: string): Promise<{ result: string; scheduleId: string | null; consensusTimestamp: string | null } | null>;
  scheduledInnerResult(transactionId: string): Promise<string | null>;
  latestTransactionTimestamp(): Promise<bigint>;
  simulateContractCall(input: { from: string; to: string; valueTinybar: bigint; data: string }): Promise<{ ok: true } | { ok: false; reason: string }>;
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
  lastVerdict?: string;
  resolver?: string;
};

export interface NameServicePort {
  readCommittee(parentName: string): Promise<{
    members: CommitteeMember[];
    treasuryAccountId: string;
    topics: { requests: string; proposals: string; verdicts: string; heartbeats?: string };
  }>;
}

export interface ClockPort {
  nowMs(): number;
}

/** Web onboarding ports. No SDK, filesystem, or HTTP belongs in this use case. */
export interface SponsorLedgerPort {
  /** The id the next creation will carry, fixed before anything is sent so that an unknown outcome can be settled by asking about this very transaction. */
  newTransactionId(): string;
  createVisitor(publicKey: string, transactionId: string): Promise<string>;
}
/** A creation that was started and has not yet been recorded as an account: the sponsor may or may not have paid for it. */
export type CreateAttempt = { publicKey: string; transactionId: string; startedAtMs: number };
export interface VisitorStorePort {
  accountFor(publicKey: string): Promise<string | null>;
  /** Records the account and drops the key's open attempt. */
  save(publicKey: string, accountId: string): Promise<void>;
  attemptFor(publicKey: string): Promise<CreateAttempt | null>;
  /** Durable before the sponsor is called. */
  beginAttempt(attempt: CreateAttempt): Promise<void>;
  clearAttempt(publicKey: string): Promise<void>;
  hasAccount(accountId: string): Promise<boolean>;
}
export interface IpLimitStorePort { read(): Promise<Record<string, number[]>>; save(value: Record<string, number[]>): Promise<void>; }
/** What the mirror node shows for one account-create transaction: its result and, on success, the new account. */
export type AccountCreateResult = { result: string; accountId: string | null };
export interface SponsoredAccountLookupPort {
  /** The account the sponsor already created for this public key (as the mirror node sees it), or null. */
  sponsoredAccountFor(publicKey: string): Promise<string | null>;
  /** The consensus result of this exact transaction, or null while the mirror node has no record of it. */
  accountCreateResult(transactionId: string): Promise<AccountCreateResult | null>;
  /** Consensus second of the newest transaction the mirror node has imported: how far its view of the network reaches. */
  mirrorLatestSec(): Promise<bigint>;
}
export interface AccountCreateCounterPort { createdBySponsorSince(sponsorAccountId: string, sinceMs: number): Promise<number>; }
export type AccountCounts = { hour: number; day: number; total: number };
export interface AccountCountsPort { read(nowMs: number): Promise<AccountCounts>; }
export type ChallengeInput = { challengeId: string; salt: string; expiresAt: number; mac: string };
export interface ChallengePort { authentic(input: ChallengeInput): boolean; used(challengeId: string): boolean; markUsed(challengeId: string, expiresAt: number): void; }

/** Everything a relayed transaction says about itself, read from the signed bytes and nothing else. */
export type DecodedRelay = { topicId: string; message: Uint8Array; chunked: boolean; payer: string; transactionId: string };
export interface RelayDecoderPort { decode(bytes: Uint8Array): DecodedRelay; }
export interface RelayLedgerPort { submit(bytes: Uint8Array): Promise<{ transactionId: string; sequence: number }>; }
export interface ScheduleOutcomePort { scheduledInnerResultAt(consensusTimestamp: string): Promise<string | null>; }
export type TreasuryHoldings = { hbarTinybar: bigint; tokens: Array<{ symbol: string; balance: bigint; decimals: number }> };
export interface TreasuryHoldingsPort { holdings(accountId: string, tokens: Array<{ symbol: string; tokenId: string }>): Promise<TreasuryHoldings>; }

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

export interface HeartbeatTopicPort {
  beat(): Promise<void>;
}

/** A committee verdict read back from the verdicts topic; its signature was checked against the named agent's ENS key. No reasons: any reason text may be LLM output shaped by an earlier pitch. */
export type RecentVerdict = { agent: string; scheduleId: string; vote: "yes" | "no"; atMs: number };

export interface VerdictHistoryPort {
  /** Newest first, at most `limit`; verdicts on the pitch or schedule under deliberation are left out so agents vote independently. */
  recent(limit: number, exclude: { pitchId: string; scheduleId: string }): Promise<RecentVerdict[]>;
}

export interface SignerPort {
  scheduleSign(scheduleId: string): Promise<{ status: string }>;
}

export interface CursorStorePort {
  get(): Promise<number>;
  set(sequenceNumber: number): Promise<void>;
}

export type ProposalState = "creating" | "created" | "published" | "selfRejected" | "rejected" | "executed" | "swapFailed" | "expired" | "failed";
export type ProposalRecord = {
  pitchId: string; requestSeq: number; requestPayer: string; amountTinybar: bigint; target: SwapTarget;
  createdAtMs: number; validStartSec: bigint; transactionId?: string; scheduleId?: string;
  expirationSec?: bigint; body?: ScheduledSwapBody; bodyHash?: string; state: ProposalState;
  verdictsFrom?: number; reasons?: string[]; outcome?: string;
};
export type ProposalSkip = { requestSeq: number; reason: string; atMs: number };
export type ProposerJournal = {
  requestCursor: number; verdictCursor: number; proposals: ProposalRecord[]; skips: ProposalSkip[];
  skipCount: number; sponsoredPayers: string[];
};

export interface ProposerJournalPort {
  load(): Promise<ProposerJournal | null>;
  save(journal: ProposerJournal): Promise<void>;
}

export interface ProposerLedgerPort {
  newTransactionId(): string;
  buildSwapCalldata(input: { amountOutMin: bigint; path: string[]; recipient: string; deadlineSec: bigint }): string;
  createSwapSchedule(transactionId: string, params: { payerAccountId: string; scheduleMemo: string; expirationSec: bigint; gas: bigint; payableTinybar: bigint; maxTransactionFeeTinybar: bigint; calldata: string }): Promise<{ scheduleId: string }>;
  deleteSchedule(scheduleId: string): Promise<{ status: string }>;
  publishProposal(json: string): Promise<void>;
}

export interface VerdictVerifierPort {
  verify(publicKeyHex: string, payloadJson: string, signatureHex: string): boolean;
}
