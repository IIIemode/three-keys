import type { MarketSnapshot, RoomSnapshot } from "@three-keys/application";

export type MemberView = { name: string; label: string; vendor: string; model: string; hederaAccount: string; hederaPubkey: string; agentContext: string; lastVerdict?: string; resolver?: string };
export type CommitteeView = {
  ready: boolean; reason: string; asOf: number | null; treasury: MarketSnapshot["treasury"]; peg: MarketSnapshot["peg"]; stress: MarketSnapshot["stress"]; limits: RoomSnapshot["limits"];
  pitchRange: { minTinybar: string; maxTinybar: string };
  committee?: { treasuryAccountId: string; topics: { requests: string; proposals: string; verdicts: string; heartbeats?: string }; members: MemberView[] };
};
export type StatsView = { accounts: number | null; accountsToday: number; uniquePayers: number; requests: number; pitches: number; executed: number; rejected: number; asOf: number };
