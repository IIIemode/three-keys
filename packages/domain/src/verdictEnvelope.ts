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

export const MAX_HCS_MESSAGE_BYTES = 1024;

export function canonicalVerdictPayload(payload: VerdictPayload): string {
  return canonicalJson(payload);
}

/** Measures the exact JSON submitted to HCS, including canonical payload and hex signature. */
export function envelopeFits(payloadJson: string, signatureHex: string): boolean {
  return new TextEncoder().encode(`{"payload":${payloadJson},"sig":"${signatureHex}"}`).length <= MAX_HCS_MESSAGE_BYTES;
}
