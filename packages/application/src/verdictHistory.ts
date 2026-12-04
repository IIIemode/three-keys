import { canonicalJson, parseVerdictEnvelope } from "@three-keys/domain";
import type { CommitteeMember, MirrorPort, RecentVerdict, VerdictHistoryPort, VerdictVerifierPort } from "./ports.js";

const SCAN = 60;
// Date accepts at most 8.64e15 ms; a larger signed atMs from one compromised peer must not throw in every honest prompt.
const MAX_DATE_MS = 8_640_000_000_000_000;

/**
 * The last committee verdicts for the LLM prompt, read from the verdicts topic. The topic's submit key admits any of
 * the three agents, so each verdict counts only under its own agent's ENS key; anything unsigned, chunked or naming an
 * unknown agent is dropped. Reasons never pass: a verdict does not say which reason came from the policy and which from
 * an LLM that read an attacker's thesis, and even an exact code (`PEG`) can be LLM output. Agent, vote and time only.
 */
export class TopicVerdictHistory implements VerdictHistoryPort {
  constructor(private readonly deps: { mirror: Pick<MirrorPort, "latestTopicMessages">; verifier: VerdictVerifierPort; members: Pick<CommitteeMember, "label" | "hederaPubkey">[]; topicId: string }) {}

  async recent(limit: number, exclude: { pitchId: string; scheduleId: string }): Promise<RecentVerdict[]> {
    const messages = await this.deps.mirror.latestTopicMessages(this.deps.topicId, SCAN);
    const seen = new Set<string>(); const out: RecentVerdict[] = [];
    for (const message of [...messages].sort((a, b) => b.sequenceNumber - a.sequenceNumber)) {
      if (out.length >= limit) break;
      if (message.chunkTotal !== 1) continue;
      const parsed = parseVerdictEnvelope(decode(message.messageBase64));
      if (parsed === null) continue;
      const { payload } = parsed;
      if (payload.atMs < 0 || payload.atMs > MAX_DATE_MS) continue;
      if (payload.pitchId === exclude.pitchId || payload.scheduleId === exclude.scheduleId) continue;
      const member = this.deps.members.find((candidate) => candidate.label === payload.agent);
      if (member === undefined || !this.deps.verifier.verify(member.hederaPubkey, canonicalJson(payload), parsed.sig)) continue;
      // An outbox retry republishes the same verdict: count it once.
      const key = `${payload.agent}|${payload.scheduleId}|${payload.bodyHash}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ agent: payload.agent, scheduleId: payload.scheduleId, vote: payload.vote, atMs: payload.atMs });
    }
    return out;
  }
}

function decode(base64: string): unknown {
  try { return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)))); } catch { return null; }
}
