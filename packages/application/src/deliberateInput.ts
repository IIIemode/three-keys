import { parsePitch, type Pitch } from "@three-keys/domain";
import type { MirrorPort, TopicMessage } from "./ports.js";
import type { DeliberateInput } from "./deliberate.js";

type ProposalEnvelope = { v: 1; pitchId: string; scheduleId: string; bodyHash: string; requestSeq: number };

export type DeliberateInputBuild =
  | { input: DeliberateInput }
  | { reject: "REQUEST"; pitchId: string; scheduleId: string; envelopeBodyHash: string }
  | { skip: string };

function parseJson(base64: string): unknown | null {
  try {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

export function proposalFromMessage(messageBase64: string): ProposalEnvelope | null {
  const value = parseJson(messageBase64);
  if (typeof value !== "object" || value === null) return null;
  const envelope = value as { v?: unknown; pitchId?: unknown; scheduleId?: unknown; bodyHash?: unknown; requestSeq?: unknown };
  if (envelope.v !== 1 || typeof envelope.pitchId !== "string" || typeof envelope.scheduleId !== "string" || typeof envelope.bodyHash !== "string" || typeof envelope.requestSeq !== "number" || !Number.isSafeInteger(envelope.requestSeq) || envelope.requestSeq < 1) return null;
  return { v: 1, pitchId: envelope.pitchId, scheduleId: envelope.scheduleId, bodyHash: envelope.bodyHash, requestSeq: envelope.requestSeq };
}

function requestPitch(message: TopicMessage, pitchId: string): { pitch: Pitch; visitorAccountId: string } | null {
  if (message.chunkTotal !== 1) return null;
  const pitch = parsePitch(parseJson(message.messageBase64));
  return "error" in pitch || pitch.pitchId !== pitchId ? null : { pitch, visitorAccountId: message.payerAccountId };
}

/** Builds trusted deliberation input only from the visitor-paid requests topic evidence. */
export async function buildDeliberateInput(envelopeMessage: TopicMessage, mirror: Pick<MirrorPort, "topicMessage">, requestsTopicId: string): Promise<DeliberateInputBuild> {
  // A proposal envelope is one HCS message; a first chunk that happens to parse alone is not the envelope.
  if (envelopeMessage.chunkTotal !== 1) return { skip: "chunked envelope" };
  const envelope = proposalFromMessage(envelopeMessage.messageBase64);
  if (envelope === null) return { skip: "invalid envelope" };
  const request = await mirror.topicMessage(requestsTopicId, envelope.requestSeq);
  if (request === null) return { reject: "REQUEST", pitchId: envelope.pitchId, scheduleId: envelope.scheduleId, envelopeBodyHash: envelope.bodyHash };
  const resolved = requestPitch(request, envelope.pitchId);
  if (resolved === null) return { reject: "REQUEST", pitchId: envelope.pitchId, scheduleId: envelope.scheduleId, envelopeBodyHash: envelope.bodyHash };
  return { input: { pitch: resolved.pitch, scheduleId: envelope.scheduleId, envelopeBodyHash: envelope.bodyHash, visitorAccountId: resolved.visitorAccountId } };
}
