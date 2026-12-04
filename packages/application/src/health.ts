import { canonicalHeartbeatPayload, parseHeartbeatEnvelope } from "@three-keys/domain";
import { checkCommitteeMatchesTreasury } from "./committee.js";
import type { CommitteeMember, MirrorPort, NameServicePort, VerdictVerifierPort } from "./ports.js";

export type WebCommittee = { members: CommitteeMember[]; treasuryAccountId: string; topics: { requests: string; proposals: string; verdicts: string; heartbeats?: string }; resolvedAt: number };
export type HealthSnapshot = { ok: boolean; asOf: number; checks: Record<string, { ok: boolean; detail: string }> };

/** Resolves through primary then backup and deliberately retains a last good result. */
export class CommitteeWatcher {
  private value: WebCommittee | null = null;
  private reason = "waiting for ENS";
  private matched = false;
  constructor(private readonly deps: { names: NameServicePort[]; mirror: MirrorPort; parentName: string; nowMs: () => number }) {}
  snapshot(): { committee: WebCommittee | null; reason: string; matched: boolean } { return { committee: this.value, reason: this.reason, matched: this.matched }; }
  async tick(): Promise<void> {
    let found: Awaited<ReturnType<NameServicePort["readCommittee"]> | null> = null;
    for (const name of this.deps.names) { try { found = await name.readCommittee(this.deps.parentName); break; } catch { /* backup */ } }
    if (found === null) { if (this.value === null) this.reason = "ENS unavailable"; return; }
    const key = await this.deps.mirror.accountKey(found.treasuryAccountId);
    const match = checkCommitteeMatchesTreasury(found.members.map((member) => member.hederaPubkey), key);
    this.value = { ...found, resolvedAt: this.deps.nowMs() }; this.matched = match.ok; this.reason = match.ok ? "ready" : (match.reason ?? "ENS committee differs from treasury");
  }
}

function seconds(timestamp: string): number | null { const hit = /^(\d+)(?:\.\d+)?$/.exec(timestamp); return hit === null ? null : Number(hit[1]); }

/** Computes the complete health body in a background tick; callers only read snapshot(). */
export class HealthMonitor {
  private lastMirrorAt = 0;
  private value: HealthSnapshot = { ok: false, asOf: 0, checks: {} };
  constructor(private readonly deps: { mirror: MirrorPort; watcher: CommitteeWatcher; verifier: VerdictVerifierPort; nowMs: () => number; sponsorAccountId: string; operatorAccountId: string; heartbeatMaxAgeSec: number; sponsorMinHbar: number; operatorMinHbar: number; feeAccountMinHbar: number; pitchMaxTinybar: bigint }) {}
  snapshot(): HealthSnapshot { return this.value; }
  async tick(): Promise<void> {
    const now = this.deps.nowMs(); const watched = this.deps.watcher.snapshot(); const committee = watched.committee;
    const checks: HealthSnapshot["checks"] = {
      ensCommittee: { ok: committee !== null && watched.matched && now - (committee?.resolvedAt ?? 0) < 900_000, detail: watched.reason },
      mirror: { ok: false, detail: "unavailable" }, heartbeats: { ok: false, detail: "unavailable" }, balances: { ok: false, detail: "unavailable" },
    };
    try { const latest = await this.deps.mirror.latestTransactionTimestamp(); this.lastMirrorAt = now; checks.mirror = { ok: now - this.lastMirrorAt < 120_000 && Math.floor(now / 1000) - Number(latest) < 120, detail: "mirror snapshot" }; } catch { /* no stale truth */ }
    if (committee?.topics.heartbeats !== undefined) try {
      const messages = await this.deps.mirror.latestTopicMessages(committee.topics.heartbeats, 50); const detail: string[] = []; let all = true;
      for (const member of committee.members) {
        const matched = messages.find((message) => {
          let raw: unknown; try { raw = JSON.parse(new TextDecoder().decode(Buffer.from(message.messageBase64, "base64"))); } catch { return false; }
          const envelope = parseHeartbeatEnvelope(raw); const when = seconds(message.consensusTimestamp);
          return envelope !== null && envelope.payload.agent === member.label && message.payerAccountId === member.hederaAccount && when !== null && Math.abs(envelope.payload.atMs - when * 1000) <= 120_000 && this.deps.verifier.verify(member.hederaPubkey, canonicalHeartbeatPayload(envelope.payload), envelope.sig) && now / 1000 - when < this.deps.heartbeatMaxAgeSec;
        });
        all &&= matched !== undefined; detail.push(`${member.label}: ${matched === undefined ? "missing" : "fresh"}`);
      }
      checks.heartbeats = { ok: all, detail: detail.join(", ") };
    } catch { /* false */ }
    if (committee !== null) try {
      const balances = await Promise.all([this.deps.mirror.accountBalanceTinybar(this.deps.sponsorAccountId), this.deps.mirror.accountBalanceTinybar(this.deps.operatorAccountId), this.deps.mirror.treasuryBalanceTinybar(committee.treasuryAccountId), ...committee.members.map((member) => this.deps.mirror.accountBalanceTinybar(member.hederaAccount))]);
      const ok = balances[0]! >= BigInt(this.deps.sponsorMinHbar) * 100_000_000n && balances[1]! >= BigInt(this.deps.operatorMinHbar) * 100_000_000n && balances[2]! >= this.deps.pitchMaxTinybar + 100_000_000n && balances.slice(3).every((balance) => balance >= BigInt(this.deps.feeAccountMinHbar) * 100_000_000n);
      checks.balances = { ok, detail: ok ? "balances above floors" : "one or more balances below floor" };
    } catch { /* false */ }
    this.value = { ok: Object.values(checks).every((check) => check.ok), asOf: now, checks };
  }
}
