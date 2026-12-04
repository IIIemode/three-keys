import { canonicalHeartbeatPayload, canonicalJson, parseHeartbeatEnvelope, parsePitch, parseVerdictEnvelope, tally, type VerdictPayload } from "@three-keys/domain";
import type { CommitteeMember, MirrorPort, TopicMessage, VerdictVerifierPort } from "./ports.js";

export type RoomPitchState = "waiting" | "deliberating" | "settling" | "executed" | "swapFailed" | "rejected" | "expired" | "notProposed";
export type RoomPitch = { pitchId: string; requestSeq: number; payer: string; thesis: string; amountTinybar: string; target: "USDC" | "SAUCE"; createdAtSec?: number; scheduleId?: string; bodyHash?: string; expirationSec?: number; state: RoomPitchState; verdicts: Array<VerdictPayload & { sequence: number }>; signatures: number; outcome?: string };
export type RoomSnapshot = { asOf: number; pitches: RoomPitch[]; requests: number; schedules: number; executed: number; rejected: number; limits?: { schedulesLastHour: number; maxSchedulesPerHour: number; schedulesToday: number; maxSchedulesPerDay: number; treasurySpentTodayTinybar: string; dailyCapTinybar: string; nextSlotAtMs: number | null } };
type Proposal = { pitchId: string; scheduleId: string; bodyHash: string; requestSeq: number };

function decode(message: TopicMessage): unknown | null { try { return JSON.parse(new TextDecoder().decode(Buffer.from(message.messageBase64, "base64"))); } catch { return null; } }
function seconds(timestamp: string): number | null { const match = /^(\d+)(?:\.\d+)?$/.exec(timestamp); return match === null ? null : Number(match[1]); }
function proposal(value: unknown): Proposal | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  return v.v === 1 && typeof v.pitchId === "string" && typeof v.scheduleId === "string" && typeof v.bodyHash === "string" && Number.isSafeInteger(v.requestSeq) && (Object.keys(v).sort().join(",") === "bodyHash,pitchId,requestSeq,scheduleId,v") ? v as Proposal : null;
}

/** Bounded background reader for the public room. HTTP handlers consume snapshot() only. */
export class RoomIndexer {
  private cursors = { requests: 0, proposals: 0, verdicts: 0 };
  private requests = new Map<number, { pitchId: string; payer: string; thesis: string; amountTinybar: string; target: "USDC" | "SAUCE"; atSec: number }>();
  private proposed: RoomPitch[] = [];
  private verdicts = new Map<string, Array<VerdictPayload & { sequence: number }>>();
  private lastAsOf = 0;
  constructor(private readonly deps: { mirror: MirrorPort; verifier: VerdictVerifierPort; committee: () => CommitteeMember[] | null; topics: () => { requests: string; proposals: string; verdicts: string } | null; nowMs: () => number; maxRequestAgeSec: number; limits?: { maxSchedulesPerHour: number; maxSchedulesPerDay: number; dailyCapTinybar: string } }) {}
  snapshot(): RoomSnapshot { const all = this.proposed.map((pitch) => ({ ...pitch, verdicts: [...pitch.verdicts] })); const now = this.deps.nowMs(); const recent = all.filter((p) => (p.createdAtSec ?? 0) * 1000 > now - 3_600_000); const today = all.filter((p) => (p.createdAtSec ?? 0) * 1000 > now - 86_400_000); const limits = this.deps.limits === undefined ? undefined : { schedulesLastHour: recent.length, maxSchedulesPerHour: this.deps.limits.maxSchedulesPerHour, schedulesToday: today.length, maxSchedulesPerDay: this.deps.limits.maxSchedulesPerDay, treasurySpentTodayTinybar: today.reduce((sum, p) => sum + BigInt(p.amountTinybar), 0n).toString(), dailyCapTinybar: this.deps.limits.dailyCapTinybar, nextSlotAtMs: recent.length < this.deps.limits.maxSchedulesPerHour ? null : Math.min(...recent.map((p) => (p.createdAtSec ?? 0) * 1000)) + 3_600_000 }; return { asOf: this.lastAsOf, pitches: all, requests: this.requests.size, schedules: all.length, executed: all.filter((p) => p.state === "executed").length, rejected: all.filter((p) => p.state === "rejected").length, ...(limits === undefined ? {} : { limits }) }; }
  async tick(): Promise<void> {
    const topics = this.deps.topics(); const committee = this.deps.committee(); if (topics === null || committee === null) return;
    await this.readRequests(topics.requests); await this.readProposals(topics.proposals); await this.readVerdicts(topics.verdicts, committee);
    await this.refreshOpen(); this.lastAsOf = this.deps.nowMs();
  }
  private async pages(topic: string, cursor: number): Promise<{ messages: TopicMessage[]; cursor: number }> {
    let next = cursor; const messages: TopicMessage[] = [];
    for (let page = 0; page < 5; page += 1) { const part = await this.deps.mirror.topicMessagesPage(topic, next, 100); if (part.length === 0) break; messages.push(...part); next = part[part.length - 1]!.sequenceNumber; if (part.length < 100) break; }
    return { messages, cursor: next };
  }
  private async readRequests(topic: string): Promise<void> {
    if (this.cursors.requests === 0) this.cursors.requests = Math.max(0, (await this.deps.mirror.topicHeadSequence(topic)) - 300);
    const read = await this.pages(topic, this.cursors.requests); this.cursors.requests = read.cursor;
    for (const message of read.messages) { if (message.chunkTotal !== 1) continue; const parsed = parsePitch(decode(message)); const atSec = seconds(message.consensusTimestamp); if (!("error" in parsed) && atSec !== null) this.requests.set(message.sequenceNumber, { pitchId: parsed.pitchId, payer: message.payerAccountId, thesis: parsed.thesis, amountTinybar: parsed.action.amountTinybar.toString(), target: parsed.action.to, atSec }); }
    while (this.requests.size > 100) this.requests.delete(this.requests.keys().next().value!);
  }
  private async readProposals(topic: string): Promise<void> {
    const read = await this.pages(topic, this.cursors.proposals); this.cursors.proposals = read.cursor;
    for (const message of read.messages) { if (message.chunkTotal !== 1) continue; const item = proposal(decode(message)); const atSec = seconds(message.consensusTimestamp); if (item === null || atSec === null || this.proposed.some((p) => p.scheduleId === item.scheduleId)) continue; const request = this.requests.get(item.requestSeq); if (request === undefined || request.pitchId !== item.pitchId) continue; this.proposed.push({ pitchId: item.pitchId, requestSeq: item.requestSeq, payer: request.payer, thesis: request.thesis, amountTinybar: request.amountTinybar, target: request.target, createdAtSec: atSec, scheduleId: item.scheduleId, bodyHash: item.bodyHash, state: "deliberating", verdicts: [], signatures: 0 }); }
  }
  private async readVerdicts(topic: string, committee: CommitteeMember[]): Promise<void> {
    if (this.cursors.verdicts === 0) this.cursors.verdicts = Math.max(0, (await this.deps.mirror.topicHeadSequence(topic)) - 300);
    const read = await this.pages(topic, this.cursors.verdicts); this.cursors.verdicts = read.cursor;
    for (const message of read.messages) { if (message.chunkTotal !== 1) continue; const parsed = parseVerdictEnvelope(decode(message)); if (parsed === null) continue; const member = committee.find((candidate) => candidate.label === parsed.payload.agent); if (member === undefined || !this.deps.verifier.verify(member.hederaPubkey, canonicalJson(parsed.payload), parsed.sig)) continue; if (!this.proposed.some((pitch) => pitch.scheduleId === parsed.payload.scheduleId && pitch.bodyHash === parsed.payload.bodyHash)) continue; const items = this.verdicts.get(parsed.payload.scheduleId) ?? []; if (!items.some((item) => item.agent === parsed.payload.agent)) { items.push({ ...parsed.payload, sequence: message.sequenceNumber }); this.verdicts.set(parsed.payload.scheduleId, items); }
    }
  }
  private async refreshOpen(): Promise<void> {
    const nowSec = Math.floor(this.deps.nowMs() / 1000); const committee = this.deps.committee() ?? [];
    for (const pitch of this.proposed) {
      if (["executed", "swapFailed", "rejected", "expired"].includes(pitch.state)) continue;
      const schedule = await this.deps.mirror.getSchedule(pitch.scheduleId!); if (schedule === null) continue;
      if (schedule.expirationSec === null) delete pitch.expirationSec; else pitch.expirationSec = Number(schedule.expirationSec); pitch.verdicts = this.verdicts.get(pitch.scheduleId!) ?? [];
      pitch.signatures = schedule.signaturePublicKeyPrefixes.filter((prefix) => committee.some((member) => member.hederaPubkey.toLowerCase().startsWith(prefix.toLowerCase()))).length;
      const counted = tally(committee.map((member) => member.label), pitch.verdicts.map((item) => ({ member: item.agent, scheduleId: item.scheduleId, bodyHash: item.bodyHash, vote: item.vote })), pitch.scheduleId!, pitch.bodyHash!);
      if (schedule.executedTimestamp !== null) { const extended = this.deps.mirror as MirrorPort & { scheduledInnerResultAt?: (timestamp: string) => Promise<string | null> }; const outcome = extended.scheduledInnerResultAt === undefined ? null : await extended.scheduledInnerResultAt(schedule.executedTimestamp); if (outcome === null) delete pitch.outcome; else pitch.outcome = outcome; pitch.state = outcome === null ? "settling" : outcome === "SUCCESS" ? "executed" : "swapFailed"; }
      else if (schedule.deleted || counted.outcome === "rejected") pitch.state = "rejected";
      else if (schedule.expirationSec !== null && Number(schedule.expirationSec) < nowSec) pitch.state = "expired";
      else pitch.state = "deliberating";
    }
  }
  stateForUnproposed(sequence: number): RoomPitchState | null { const request = this.requests.get(sequence); return request !== undefined && Math.floor(this.deps.nowMs() / 1000) - request.atSec > this.deps.maxRequestAgeSec + 60 ? "notProposed" : null; }
}
