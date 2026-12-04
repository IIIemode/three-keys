import { canonicalJson } from "./canonical.js";

export type HeartbeatPayload = { kind: "heartbeat"; agent: string; atMs: number };
export type HeartbeatEnvelope = { payload: HeartbeatPayload; sig: string };

export function canonicalHeartbeatPayload(payload: HeartbeatPayload): string {
  return canonicalJson(payload);
}

/** Parses a heartbeat envelope only; verdict envelopes deliberately cannot cross this boundary. */
export function parseHeartbeatEnvelope(value: unknown): HeartbeatEnvelope | null {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).sort().join(",") !== "payload,sig") return null;
  const envelope = value as Record<string, unknown>;
  const payload = envelope.payload;
  if (typeof envelope.sig !== "string" || !/^[0-9a-f]{128}$/i.test(envelope.sig) || typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (Object.keys(record).sort().join(",") !== "agent,atMs,kind" || record.kind !== "heartbeat" || typeof record.agent !== "string" || !/^[a-z0-9-]{1,32}$/.test(record.agent) || typeof record.atMs !== "number" || !Number.isSafeInteger(record.atMs) || record.atMs <= 0) return null;
  return { payload: record as HeartbeatPayload, sig: envelope.sig };
}
