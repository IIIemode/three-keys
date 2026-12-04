import { canonicalHeartbeatPayload, parseHeartbeatEnvelope } from "@three-keys/domain";
import { checkCommitteeMatchesTreasury } from "./committee.js";
import type { CommitteeMember, MirrorPort, NameServicePort, TopicMessage, VerdictVerifierPort } from "./ports.js";

export type WebCommittee = { members: CommitteeMember[]; treasuryAccountId: string; topics: { requests: string; proposals: string; verdicts: string; heartbeats?: string }; resolvedAt: number };
export type HealthCheck = { ok: boolean; detail: string; agents?: Array<{ agent: string; ok: boolean; ageSec: number | null; sequence: number | null }> };
export type HealthSnapshot = { ok: boolean; asOf: number; checks: Record<string, HealthCheck> };

const HBAR = 100_000_000n;
const COMMITTEE_MAX_AGE_MS = 900_000;
const MIRROR_MAX_AGE_MS = 120_000;
const HEARTBEAT_SKEW_MS = 120_000;

/** Resolves through primary then backup ENS and deliberately retains the last good committee. */
export class CommitteeWatcher {
  private value: WebCommittee | null = null;
  private reason = "waiting for ENS";
  private matched = false;
  constructor(private readonly deps: { names: NameServicePort[]; mirror: MirrorPort; parentName: string; nowMs: () => number }) {}

  snapshot(): { committee: WebCommittee | null; reason: string; matched: boolean } { return { committee: this.value, reason: this.reason, matched: this.matched }; }

  private async resolve(): Promise<Awaited<ReturnType<NameServicePort["readCommittee"]>> | null> {
    for (const name of this.deps.names) { try { return await name.readCommittee(this.deps.parentName); } catch { /* try the backup */ } }
    return null;
  }

  async tick(): Promise<void> {
    const found = await this.resolve();
    const subject = found ?? this.value;
    if (subject === null) { this.reason = "ENS unavailable"; return; }
    let key; try { key = await this.deps.mirror.accountKey(subject.treasuryAccountId); } catch { if (this.value === null) this.reason = "treasury key unavailable"; return; }
    // A mismatch is adopted at once; only a resolution failure falls back to the last good value.
    const match = checkCommitteeMatchesTreasury(subject.members.map((member) => member.hederaPubkey), key);
    this.matched = match.ok; this.reason = match.ok ? "ready" : (match.reason ?? "ENS committee differs from treasury");
    if (found !== null) this.value = { ...found, resolvedAt: this.deps.nowMs() };
  }
}

function seconds(timestamp: string): number | null { const hit = /^(\d+)(?:\.\d+)?$/.exec(timestamp); return hit === null ? null : Number(hit[1]); }

type Pulse = { when: number; sequence: number };

/** The newest message that is a heartbeat of exactly this agent: its key, its fee account, a believable clock. */
function authenticPulse(messages: TopicMessage[], member: CommitteeMember, verifier: VerdictVerifierPort): { newest: Pulse | null; claimed: boolean } {
  let newest: Pulse | null = null; let claimed = false;
  for (const message of messages) {
    let raw: unknown; try { raw = JSON.parse(new TextDecoder().decode(Buffer.from(message.messageBase64, "base64"))); } catch { continue; }
    const envelope = parseHeartbeatEnvelope(raw);
    if (envelope === null || envelope.payload.agent !== member.label) continue;
    claimed = true;
    const when = seconds(message.consensusTimestamp);
    if (when === null || message.payerAccountId !== member.hederaAccount) continue;
    if (Math.abs(envelope.payload.atMs - when * 1000) > HEARTBEAT_SKEW_MS) continue;
    if (!verifier.verify(member.hederaPubkey, canonicalHeartbeatPayload(envelope.payload), envelope.sig)) continue;
    if (newest === null || when > newest.when || (when === newest.when && message.sequenceNumber > newest.sequence)) newest = { when, sequence: message.sequenceNumber };
  }
  return { newest, claimed };
}

/** Computes the complete health body in a background tick; callers only read snapshot(). */
export class HealthMonitor {
  private value: HealthSnapshot = { ok: false, asOf: 0, checks: { startup: { ok: false, detail: "first health cycle has not finished" } } };
  constructor(private readonly deps: {
    mirror: MirrorPort; watcher: CommitteeWatcher; verifier: VerdictVerifierPort; nowMs: () => number; mirrorPolledAt: () => number | null;
    sponsorAccountId: string; operatorAccountId: string; heartbeatMaxAgeSec: number; sponsorMinHbar: number; operatorMinHbar: number; feeAccountMinHbar: number; pitchMaxTinybar: bigint;
  }) {}

  snapshot(): HealthSnapshot { return this.value; }

  async tick(): Promise<void> {
    const now = this.deps.nowMs(); const watched = this.deps.watcher.snapshot(); const committee = watched.committee;
    const checks: HealthSnapshot["checks"] = {
      ensCommittee: this.committeeCheck(now, watched),
      mirror: await this.mirrorCheck(now),
      heartbeats: await this.heartbeatCheck(now, committee),
      balances: await this.balanceCheck(committee),
    };
    this.value = { ok: Object.values(checks).every((check) => check.ok), asOf: now, checks };
  }

  private committeeCheck(now: number, watched: ReturnType<CommitteeWatcher["snapshot"]>): HealthCheck {
    if (watched.committee === null) return { ok: false, detail: watched.reason };
    if (!watched.matched) return { ok: false, detail: watched.reason };
    const age = now - watched.committee.resolvedAt;
    return age < COMMITTEE_MAX_AGE_MS ? { ok: true, detail: `committee matches the treasury key, resolved ${Math.round(age / 1000)} s ago` } : { ok: false, detail: `last successful ENS read is ${Math.round(age / 60_000)} min old` };
  }

  private async mirrorCheck(now: number): Promise<HealthCheck> {
    const polled = this.deps.mirrorPolledAt();
    try {
      const latest = await this.deps.mirror.latestTransactionTimestamp();
      const lag = now / 1000 - Number(latest);
      if (polled === null || now - polled >= MIRROR_MAX_AGE_MS) return { ok: false, detail: "room indexer has not polled the mirror node in 2 minutes" };
      return lag < 120 ? { ok: true, detail: `latest mirror transaction ${Math.max(0, Math.round(lag))} s old` } : { ok: false, detail: `mirror node is ${Math.round(lag)} s behind` };
    } catch { return { ok: false, detail: "mirror node unavailable" }; }
  }

  private async heartbeatCheck(now: number, committee: WebCommittee | null): Promise<HealthCheck> {
    if (committee === null) return { ok: false, detail: "committee unavailable" };
    if (committee.topics.heartbeats === undefined) return { ok: false, detail: "ENS has no hcs-heartbeats topic" };
    try {
      const messages = await this.deps.mirror.latestTopicMessages(committee.topics.heartbeats, 50);
      const agents = committee.members.map((member) => {
        const { newest, claimed } = authenticPulse(messages, member, this.deps.verifier);
        const ageSec = newest === null ? null : Math.max(0, Math.round(now / 1000 - newest.when));
        return { agent: member.label, ok: newest !== null && now / 1000 - newest.when < this.deps.heartbeatMaxAgeSec, ageSec, sequence: newest?.sequence ?? null, claimed };
      });
      const detail = agents.map((agent) => `${agent.agent}: ${agent.ok ? `fresh ${agent.ageSec} s` : agent.ageSec !== null ? `stale ${agent.ageSec} s` : agent.claimed ? "no authentic pulse" : "missing"}`).join(", ");
      return { ok: agents.every((agent) => agent.ok), detail, agents: agents.map(({ claimed: _claimed, ...rest }) => rest) };
    } catch { return { ok: false, detail: "heartbeat topic unavailable" }; }
  }

  private async balanceCheck(committee: WebCommittee | null): Promise<HealthCheck> {
    if (committee === null) return { ok: false, detail: "committee unavailable" };
    try {
      const { mirror } = this.deps;
      const [sponsor, operator, treasury, ...fees] = await Promise.all([mirror.accountBalanceTinybar(this.deps.sponsorAccountId), mirror.accountBalanceTinybar(this.deps.operatorAccountId), mirror.treasuryBalanceTinybar(committee.treasuryAccountId), ...committee.members.map((member) => mirror.accountBalanceTinybar(member.hederaAccount))]);
      const low: string[] = [];
      if (sponsor! < BigInt(this.deps.sponsorMinHbar) * HBAR) low.push(`sponsor below ${this.deps.sponsorMinHbar} HBAR`);
      if (operator! < BigInt(this.deps.operatorMinHbar) * HBAR) low.push(`proposer operator below ${this.deps.operatorMinHbar} HBAR`);
      if (treasury! < this.deps.pitchMaxTinybar + HBAR) low.push("treasury below one maximum pitch plus 1 HBAR");
      committee.members.forEach((member, index) => { if (fees[index]! < BigInt(this.deps.feeAccountMinHbar) * HBAR) low.push(`${member.label} fee account below ${this.deps.feeAccountMinHbar} HBAR`); });
      return low.length === 0 ? { ok: true, detail: "balances above floors" } : { ok: false, detail: low.join("; ") };
    } catch { return { ok: false, detail: "balances unavailable" }; }
  }
}
