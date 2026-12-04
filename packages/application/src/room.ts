import { RESERVATION_GRACE_SEC, canonicalJson, isTerminalState, likelySkipReason, parsePitch, parseVerdictEnvelope, requestState, roomLimits, tally, type PitchRoomState, type SkipReason, type TreasuryDebit, type RoomLimitConfig, type RoomLimits, type VerdictPayload } from "@three-keys/domain";
import type { CommitteeMember, MirrorPort, ScheduleOutcomePort, TopicMessage, VerdictVerifierPort } from "./ports.js";

export type RoomPitchState = PitchRoomState;
export type RoomVerdict = VerdictPayload & { sequence: number };
export type RoomPitch = {
  pitchId: string; requestSeq: number; payer: string; thesis: string; amountTinybar: string; target: "USDC" | "SAUCE"; requestedAtSec: number;
  proposed: boolean; state: RoomPitchState; verdicts: RoomVerdict[]; signatures: number;
  createdAtSec?: number; scheduleId?: string; bodyHash?: string; expirationSec?: number; executedTimestamp?: string; outcome?: string;
  /** Only on a request the proposer skipped (`notProposed`): the likeliest cause, recomputed from public data. */
  skipReason?: SkipReason;
};
export type RoomSnapshot = {
  asOf: number; open: { pitchId: string; scheduleId: string; expirationSec: number | null } | null; pitches: RoomPitch[];
  requests: number; uniquePayers: number; schedules: number; executed: number; rejected: number; limits: RoomLimits;
};

type Request = { seq: number; pitchId: string; payer: string; thesis: string; amountTinybar: string; target: "USDC" | "SAUCE"; atSec: number };
type Proposal = { pitchId: string; scheduleId: string; bodyHash: string; requestSeq: number };
type Cursor = "requests" | "proposals" | "verdicts";

const PAGE = 100; const MAX_PAGES = 5; const BACKFILL = 300; const KEEP_REQUESTS = 100; const KEEP_VERDICT_SCHEDULES = 400; const FEED = 50;
const EXPIRY_GRACE_SEC = 10;

function decode(message: TopicMessage): unknown | null { try { return JSON.parse(new TextDecoder().decode(Buffer.from(message.messageBase64, "base64"))); } catch { return null; } }
function seconds(timestamp: string): number | null { const match = /^(\d+)(?:\.\d+)?$/.exec(timestamp); return match === null ? null : Number(match[1]); }
/**
 * States whose value the proposer and the agents still hold against the cap until expiry + 60 s (`proposer.ts:186`):
 * open schedules and every final one but `expired` (a failed swap or a rejected schedule too, though neither ever enters
 * the success-only debit list). `notProposed` and `expired` never count.
 */
function committedState(state: RoomPitchState): boolean {
  return state === "deliberating" || state === "settling" || state === "rejecting" || state === "executed" || state === "swapFailed" || state === "rejected";
}
/**
 * The panel's view of one schedule's claim on the cap. A final schedule of unknown expiry holds nothing (its hold has no
 * end the panel could name); an open one of unknown expiry holds with no end. An executed or settling swap also carries its
 * execution second, so it stays counted until the debit list reaches it.
 */
function capClaim(pitch: RoomPitch): { committed: boolean; holdUntilSec?: number; executedAtSec?: number } {
  const known = pitch.expirationSec !== undefined;
  const committed = committedState(pitch.state) && (known || !isTerminalState(pitch.state));
  return { committed, ...(known ? { holdUntilSec: pitch.expirationSec! + RESERVATION_GRACE_SEC } : {}), ...(pitch.state === "executed" || pitch.state === "settling" ? executedAt(pitch.executedTimestamp) : {}) };
}
/** The execution second by string parsing: `Number("S.999999999")` rounds up to `S+1` and would keep a debited swap in the open sum. */
function executedAt(timestamp: string | undefined): { executedAtSec?: number } {
  const sec = timestamp === undefined ? null : seconds(timestamp);
  return sec === null ? {} : { executedAtSec: sec };
}
function proposal(value: unknown): Proposal | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  return v.v === 1 && typeof v.pitchId === "string" && typeof v.scheduleId === "string" && typeof v.bodyHash === "string" && Number.isSafeInteger(v.requestSeq) && Object.keys(v).sort().join(",") === "bodyHash,pitchId,requestSeq,scheduleId,v" ? v as Proposal : null;
}
function request(message: TopicMessage): Request | null {
  if (message.chunkTotal !== 1) return null;
  const parsed = parsePitch(decode(message)); const atSec = seconds(message.consensusTimestamp);
  if ("error" in parsed || atSec === null) return null;
  return { seq: message.sequenceNumber, pitchId: parsed.pitchId, payer: message.payerAccountId, thesis: parsed.thesis, amountTinybar: parsed.action.amountTinybar.toString(), target: parsed.action.to, atSec };
}

/** Bounded background reader for the public room. HTTP handlers consume snapshot()/pitch() only. */
export class RoomIndexer {
  private cursors: Record<Cursor, number> = { requests: 0, proposals: 0, verdicts: 0 };
  private started = { requests: false, verdicts: false };
  private requests = new Map<number, Request>();
  private payers = new Set<string>();
  private proposed: RoomPitch[] = [];
  private verdicts = new Map<string, RoomVerdict[]>();
  private lastPollAt: number | null = null;
  private debits: TreasuryDebit[] = [];

  constructor(private readonly deps: {
    mirror: MirrorPort; outcomes: ScheduleOutcomePort; verifier: VerdictVerifierPort; committee: () => CommitteeMember[] | null;
    topics: () => { requests: string; proposals: string; verdicts: string } | null; treasuryAccountId: () => string | null; treasuryDebits: (treasuryId: string, nowSec: bigint) => Promise<TreasuryDebit[]>; nowMs: () => number; maxRequestAgeSec: number; limits: RoomLimitConfig;
    /** One line per failed schedule refresh; the caller decides how much of the cause is safe to print. */
    log?: (scheduleId: string, cause: unknown) => void;
  }) {}

  /** Time of the last tick that read all three topics, for the mirror health check. */
  polledAt(): number | null { return this.lastPollAt; }

  snapshot(): RoomSnapshot {
    const now = this.deps.nowMs();
    const pitches = this.proposed.map((pitch) => ({ ...pitch, verdicts: [...pitch.verdicts] }));
    const open = pitches.find((pitch) => !isTerminalState(pitch.state));
    const schedules = pitches.map((pitch) => ({ atMs: (pitch.createdAtSec ?? 0) * 1000, amountTinybar: BigInt(pitch.amountTinybar), ...capClaim(pitch) }));
    return {
      asOf: this.lastPollAt ?? 0,
      open: open === undefined ? null : { pitchId: open.pitchId, scheduleId: open.scheduleId!, expirationSec: open.expirationSec ?? null },
      pitches: pitches.slice(-FEED).reverse(), requests: this.requests.size, uniquePayers: this.payers.size, schedules: pitches.length,
      executed: pitches.filter((pitch) => pitch.state === "executed").length, rejected: pitches.filter((pitch) => pitch.state === "rejected").length,
      limits: roomLimits(schedules, now, this.deps.limits, this.debits),
    };
  }

  /** The latest proposed pitch with this id, else the latest request that has not been proposed (yet). */
  pitch(pitchId: string): RoomPitch | null {
    const proposed = this.proposed.filter((pitch) => pitch.pitchId === pitchId).at(-1);
    if (proposed !== undefined) return { ...proposed, verdicts: [...proposed.verdicts] };
    const waiting = [...this.requests.values()].filter((item) => item.pitchId === pitchId && !this.proposed.some((pitch) => pitch.requestSeq === item.seq)).at(-1);
    if (waiting === undefined) return null;
    const state = requestState(waiting.atSec, false, this.deps.nowMs(), this.deps.maxRequestAgeSec);
    const skipReason = state === "notProposed" ? likelySkipReason({ seq: waiting.seq, payer: waiting.payer, amountTinybar: BigInt(waiting.amountTinybar), atMs: waiting.atSec * 1000 }, this.proposed.map((item) => ({ requestSeq: item.requestSeq, payer: item.payer, createdAtMs: (item.createdAtSec ?? 0) * 1000 })), this.deps.limits) : undefined;
    return { pitchId, requestSeq: waiting.seq, payer: waiting.payer, thesis: waiting.thesis, amountTinybar: waiting.amountTinybar, target: waiting.target, requestedAtSec: waiting.atSec, proposed: false, state, verdicts: [], signatures: 0, ...(skipReason === undefined ? {} : { skipReason }) };
  }

  async tick(): Promise<void> {
    const topics = this.deps.topics(); const committee = this.deps.committee();
    if (topics === null || committee === null) return;
    await this.readRequests(topics.requests); await this.readProposals(topics); await this.readVerdicts(topics.verdicts, committee);
    await this.refreshOpen(committee);
    // A failed read fails the tick (health sees a stale mirror); roomLimits keeps an executed swap in the open sum until
    // this list reaches its execution second, so a lagging list overstates the spend and never understates it.
    const treasury = this.deps.treasuryAccountId();
    if (treasury !== null) this.debits = await this.deps.treasuryDebits(treasury, BigInt(Math.floor(this.deps.nowMs() / 1000)));
    this.lastPollAt = this.deps.nowMs();
  }

  /** Reads at most five pages and moves the cursor after each page, so a failure keeps earlier progress. */
  private async drain(topic: string, cursor: Cursor, handle: (message: TopicMessage) => Promise<void> | void): Promise<void> {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const part = await this.deps.mirror.topicMessagesPage(topic, this.cursors[cursor], PAGE);
      for (const message of part) await handle(message);
      if (part.length > 0) this.cursors[cursor] = part[part.length - 1]!.sequenceNumber;
      if (part.length < PAGE) break;
    }
  }

  private async backfill(topic: string, cursor: "requests" | "verdicts"): Promise<void> {
    if (this.started[cursor]) return;
    this.cursors[cursor] = Math.max(0, (await this.deps.mirror.topicHeadSequence(topic)) - BACKFILL); this.started[cursor] = true;
  }

  private remember(item: Request): void {
    this.requests.set(item.seq, item); this.payers.add(item.payer);
    while (this.requests.size > KEEP_REQUESTS) this.requests.delete(this.requests.keys().next().value!);
  }

  private async readRequests(topic: string): Promise<void> {
    await this.backfill(topic, "requests");
    await this.drain(topic, "requests", (message) => { const item = request(message); if (item !== null) this.remember(item); });
  }

  private async readProposals(topics: { requests: string; proposals: string }): Promise<void> {
    await this.drain(topics.proposals, "proposals", async (message) => {
      const item = proposal(decode(message)); const atSec = seconds(message.consensusTimestamp);
      if (item === null || atSec === null || message.chunkTotal !== 1) return;
      if (this.proposed.some((pitch) => pitch.scheduleId === item.scheduleId || pitch.requestSeq === item.requestSeq)) return;
      // The request is found by sequence number: pitchId is chosen by the visitor and may repeat.
      let source = this.requests.get(item.requestSeq);
      if (source === undefined) { const raw = await this.deps.mirror.topicMessage(topics.requests, item.requestSeq); source = raw === null ? undefined : request(raw) ?? undefined; }
      if (source === undefined || source.pitchId !== item.pitchId) return;
      this.proposed.push({ pitchId: item.pitchId, requestSeq: item.requestSeq, payer: source.payer, thesis: source.thesis, amountTinybar: source.amountTinybar, target: source.target, requestedAtSec: source.atSec, proposed: true, createdAtSec: atSec, scheduleId: item.scheduleId, bodyHash: item.bodyHash, state: "deliberating", verdicts: [], signatures: 0 });
    });
  }

  private async readVerdicts(topic: string, committee: CommitteeMember[]): Promise<void> {
    await this.backfill(topic, "verdicts");
    await this.drain(topic, "verdicts", (message) => {
      if (message.chunkTotal !== 1) return;
      const parsed = parseVerdictEnvelope(decode(message));
      if (parsed === null) return;
      // Only the named agent's own key counts; the topic's submit key admits any of the three.
      const member = committee.find((candidate) => candidate.label === parsed.payload.agent);
      if (member === undefined || !this.deps.verifier.verify(member.hederaPubkey, canonicalJson(parsed.payload), parsed.sig)) return;
      const items = this.verdicts.get(parsed.payload.scheduleId) ?? [];
      if (items.some((item) => item.agent === parsed.payload.agent && item.bodyHash === parsed.payload.bodyHash)) return;
      items.push({ ...parsed.payload, sequence: message.sequenceNumber }); this.verdicts.set(parsed.payload.scheduleId, items);
      while (this.verdicts.size > KEEP_VERDICT_SCHEDULES) this.verdicts.delete(this.verdicts.keys().next().value!);
    });
  }

  private async refreshOpen(committee: CommitteeMember[]): Promise<void> {
    const nowSec = Math.floor(this.deps.nowMs() / 1000);
    for (const pitch of this.proposed) {
      if (isTerminalState(pitch.state)) continue;
      try {
        const schedule = await this.deps.mirror.getSchedule(pitch.scheduleId!);
        if (schedule === null) continue;
        if (schedule.expirationSec === null) delete pitch.expirationSec; else pitch.expirationSec = Number(schedule.expirationSec);
        if (schedule.executedTimestamp === null) delete pitch.executedTimestamp; else pitch.executedTimestamp = schedule.executedTimestamp;
        pitch.verdicts = (this.verdicts.get(pitch.scheduleId!) ?? []).filter((item) => item.bodyHash === pitch.bodyHash);
        pitch.signatures = committee.filter((member) => schedule.signaturePublicKeyPrefixes.some((prefix) => prefix !== "" && member.hederaPubkey.toLowerCase().startsWith(prefix.toLowerCase()))).length;
        const counted = tally(committee.map((member) => member.label), pitch.verdicts.map((item) => ({ member: item.agent, scheduleId: item.scheduleId, bodyHash: item.bodyHash, vote: item.vote })), pitch.scheduleId!, pitch.bodyHash!);
        if (schedule.executedTimestamp !== null) {
          const result = await this.deps.outcomes.scheduledInnerResultAt(schedule.executedTimestamp);
          if (result === null) delete pitch.outcome; else pitch.outcome = result;
          // The execution of the schedule is not a payment: only a SUCCESS inner CONTRACTCALL is.
          pitch.state = result === null ? "settling" : result === "SUCCESS" ? "executed" : "swapFailed";
        } else if (schedule.deleted) pitch.state = "rejected";
        else if (schedule.expirationSec !== null && Number(schedule.expirationSec) + EXPIRY_GRACE_SEC < nowSec) pitch.state = "expired";
        // Two no votes are not a deletion: the schedule stays open, and stays polled, until the mirror node says it is deleted.
        else pitch.state = counted.outcome === "rejected" ? "rejecting" : "deliberating";
      } catch (cause) { this.deps.log?.(pitch.scheduleId!, cause); /* keep the last known state; the next tick retries this pitch */ }
    }
  }
}
