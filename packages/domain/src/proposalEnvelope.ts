import { canonicalJson } from "./canonical.js";

export type ProposalEnvelope = {
  v: 1;
  pitchId: string;
  scheduleId: string;
  bodyHash: string;
  requestSeq: number;
};

/** Creates the only proposal message format accepted by agent workers. */
export function proposalEnvelopeJson(envelope: ProposalEnvelope): string {
  if (!Number.isSafeInteger(envelope.requestSeq) || envelope.requestSeq < 1) throw new Error("proposal request sequence is invalid");
  return canonicalJson({ v: 1, pitchId: envelope.pitchId, scheduleId: envelope.scheduleId, bodyHash: envelope.bodyHash, requestSeq: envelope.requestSeq });
}
