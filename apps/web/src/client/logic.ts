import type { RoomPitch, RoomSnapshot } from "@three-keys/application";
import type { CommitteeView, MemberView } from "../views.js";

const HASHSCAN = "https://hashscan.io/testnet";
export const links = {
  account: (id: string): string => `${HASHSCAN}/account/${encodeURIComponent(id)}`,
  topic: (id: string): string => `${HASHSCAN}/topic/${encodeURIComponent(id)}`,
  topicMessage: (topic: string, sequence: number): string => `${HASHSCAN}/topic/${encodeURIComponent(topic)}/message/${Number(sequence)}`,
  schedule: (id: string): string => `${HASHSCAN}/schedule/${encodeURIComponent(id)}`,
  transaction: (consensusTimestamp: string): string => `${HASHSCAN}/transaction/${encodeURIComponent(consensusTimestamp)}`,
  ens: (name: string): string => `https://sepolia.app.ens.domains/${encodeURIComponent(name)}`,
  resolver: (address: string): string => `https://sepolia.etherscan.io/address/${encodeURIComponent(address)}`,
};

/** Agents refuse without the model for fixed reasons (LLM, READ_FAILED, REQUEST, RETRY, policy codes): these are codes, not opinions. */
export function isAutomaticReason(reason: string): boolean { return /^[A-Z][A-Z0-9_]*(?::[A-Za-z0-9_.-]+)?$/.test(reason); }
export function reasonText(reason: string): string { return isAutomaticReason(reason) ? `automatic refusal: ${reason}` : reason; }

export function formatDuration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec)); const minutes = Math.floor(sec / 60);
  return `${minutes}:${String(sec % 60).padStart(2, "0")}`;
}

export function formatHbar(tinybar: string): string {
  const value = BigInt(tinybar); const whole = value / 100_000_000n; const fraction = (value % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${whole}${fraction === "" ? "" : `.${fraction}`}`;
}

/** ENS keeps the agent's last verdict as JSON; show it as a sentence, and anything else as it is. */
export function lastVerdictText(raw: string): string {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "object" && value !== null) {
      const { vote, pitchId, atMs } = value as { vote?: unknown; pitchId?: unknown; atMs?: unknown };
      if ((vote === "yes" || vote === "no") && typeof pitchId === "string") return `${vote === "yes" ? "Yes" : "No"} on ${pitchId.length > 18 ? `${pitchId.slice(0, 18)}…` : pitchId}${typeof atMs === "number" ? ` · ${new Date(atMs).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : ""}`;
    }
  } catch { /* not JSON */ }
  return raw;
}

export function clock(timeMs: number): string { return new Date(timeMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }

/** Why the form cannot send right now, or null. The server is stricter; this only avoids a request that will go stale in the proposer's queue. */
export function roomGate(committee: CommitteeView | null, room: RoomSnapshot | null, nowMs: number): string | null {
  if (committee === null) return "Connecting to the room…";
  if (!committee.ready) return `The room is not ready: ${committee.reason}.`;
  if (room === null) return "Loading the room state…";
  if (room.open !== null) {
    const left = room.open.expirationSec === null ? null : Math.max(1, Math.ceil(room.open.expirationSec - nowMs / 1000));
    return left === null ? "One pitch at a time - a pitch is being decided, wait a moment." : `One pitch at a time - wait ${left} s.`;
  }
  const { limits } = room;
  if (limits.nextSlotAtMs !== null && limits.nextSlotAtMs > nowMs) {
    const why = limits.schedulesLastHour >= limits.maxSchedulesPerHour ? `hourly limit reached (${limits.schedulesLastHour}/${limits.maxSchedulesPerHour})`
      : limits.schedulesToday >= limits.maxSchedulesPerDay ? `daily limit reached (${limits.schedulesToday}/${limits.maxSchedulesPerDay})` : "the treasury's daily spending cap is used up";
    return `The room is paused: ${why}. Next slot about ${clock(limits.nextSlotAtMs)}.`;
  }
  return null;
}

export type Slot = { member: MemberView; verdict: RoomPitch["verdicts"][number] | null };
/** One slot per committee member, in committee order, filled by that member's verdict. */
export function verdictSlots(members: MemberView[], verdicts: RoomPitch["verdicts"]): Slot[] {
  return members.map((member) => ({ member, verdict: verdicts.find((item) => item.agent === member.label) ?? null }));
}

export const finalStates = ["executed", "swapFailed", "rejected", "expired", "notProposed"] as const;
export function isFinal(state: RoomPitch["state"]): boolean { return (finalStates as readonly string[]).includes(state); }

export const outcomeHeadline: Record<RoomPitch["state"], string> = {
  waiting: "Waiting for the proposer", deliberating: "The committee is deciding", settling: "Approved - waiting for the swap result",
  rejecting: "Rejected - waiting for the schedule to be deleted",
  executed: "Executed: the treasury paid", swapFailed: "Approved, but the swap failed", rejected: "Rejected by the committee",
  expired: "Expired before two signatures", notProposed: "The proposer did not open a schedule",
};
export const outcomeDetail: Record<RoomPitch["state"], string> = {
  waiting: "Your signed request is on HCS. The proposer opens a scheduled transaction within seconds.",
  deliberating: "Each agent decodes the schedule from the mirror node, runs the policy, then asks its model for a yes or no.",
  rejecting: "Two agents voted no. The schedule is still open on the network until the proposer's deletion shows up on the mirror node.",
  settling: "Two signatures executed the schedule. The swap result is not on the mirror node yet.",
  executed: "The inner CONTRACTCALL returned SUCCESS: HBAR moved from the treasury into the swap.",
  swapFailed: "Two agents signed and the schedule ran, but the inner swap did not succeed, so nothing was paid out.",
  rejected: "Two agents voted no, so the proposer deleted the schedule. No funds moved.",
  expired: "The schedule reached its expiration without two signatures. No funds moved.",
  notProposed: "The proposer drops requests that are over its limits or fail its policy and does not publish the reason.",
};

/** The freshness of one background poll: when it started, when it last succeeded and how its latest attempt ended. */
export type PollState = { intervalMs: number; firstAttemptAtMs: number; lastOkAtMs: number | null; lastError: string | null };
export const STALE_AFTER_INTERVALS = 3;
export const newPoll = (intervalMs: number, firstAttemptAtMs: number): PollState => ({ intervalMs, firstAttemptAtMs, lastOkAtMs: null, lastError: null });
export const pollSucceeded = (poll: PollState, nowMs: number): PollState => ({ ...poll, lastOkAtMs: nowMs, lastError: null });
export const pollFailed = (poll: PollState, message: string): PollState => ({ ...poll, lastError: message });
/** Data is stale when the latest request failed or the last good answer (or, before any, the first attempt) is older than three polling intervals. */
export function pollIsStale(poll: PollState, nowMs: number): boolean {
  return poll.lastError !== null || nowMs - (poll.lastOkAtMs ?? poll.firstAttemptAtMs) > STALE_AFTER_INTERVALS * poll.intervalMs;
}
