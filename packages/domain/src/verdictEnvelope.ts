import { canonicalJson } from "./canonical.js";

export type VerdictPayload = {
  v: 1;
  agent: string;
  pitchId: string;
  scheduleId: string;
  bodyHash: string;
  vote: "yes" | "no";
  reasons: string[];
  atMs: number;
};

export type VerdictEnvelope = { payload: VerdictPayload; sig: string };

export const MAX_HCS_MESSAGE_BYTES = 1024;

export function canonicalVerdictPayload(payload: VerdictPayload): string {
  return canonicalJson(payload);
}

/** Parses the signed HCS verdict envelope without attempting signature verification. */
export function parseVerdictEnvelope(value: unknown): VerdictEnvelope | null {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).sort().join(",") !== "payload,sig") return null;
  const envelope = value as Record<string, unknown>;
  const payload = envelope.payload;
  if (typeof envelope.sig !== "string" || !/^[0-9a-f]{128}$/i.test(envelope.sig) || typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (Object.keys(record).sort().join(",") !== "agent,atMs,bodyHash,pitchId,reasons,scheduleId,v,vote") return null;
  if (record.v !== 1 || typeof record.agent !== "string" || typeof record.pitchId !== "string" || typeof record.scheduleId !== "string" || typeof record.bodyHash !== "string" || (record.vote !== "yes" && record.vote !== "no") || !Array.isArray(record.reasons) || record.reasons.some((reason) => typeof reason !== "string") || !Number.isSafeInteger(record.atMs)) return null;
  return { payload: record as VerdictPayload, sig: envelope.sig };
}

/** Measures the exact JSON submitted to HCS, including canonical payload and hex signature. */
export function envelopeFits(payloadJson: string, signatureHex: string): boolean {
  return new TextEncoder().encode(`{"payload":${payloadJson},"sig":"${signatureHex}"}`).length <= MAX_HCS_MESSAGE_BYTES;
}
