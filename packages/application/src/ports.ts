import type { PegReading, SwapTarget } from "@three-keys/domain";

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

export interface MirrorPort {
  getSchedule(scheduleId: string): Promise<MirrorSchedule | null>;
  listOpenTreasurySchedules(treasuryId: string, nowSec: bigint): Promise<string[]>;
  treasuryOutflowLast24hTinybar(treasuryId: string, nowSec: bigint): Promise<bigint>;
  accountIdByEvmAddress(evm: string): Promise<string | null>;
  accountKey(accountId: string): Promise<TreasuryKey | null>;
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
