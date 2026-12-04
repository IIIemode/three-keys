import type { IncomingMessage, ServerResponse } from "node:http";
import { ServiceError, type HealthSnapshot, type MarketSnapshot, type RoomPitch, type RoomSnapshot, type SlidingWindowLimiter, type VisitorInput, type WebCommittee } from "@three-keys/application";
import { clientAddress, ipLimitKey } from "@three-keys/domain";
import { readStatic } from "./static.js";
import type { AccountLimits, CommitteeView } from "./views.js";

/** Everything the HTTP layer may touch. Reads are in-memory snapshots; only onboarding and relay do network work. */
export type AppDeps = {
  nowMs: () => number; publicDir: string; trustedProxies: string[]; powBits: number; pitchRange: { minTinybar: string; maxTinybar: string }; apiLimiter: SlidingWindowLimiter;
  /** Shown next to account creation; main.ts passes the values it gives Onboarding, so the page never states another number. */
  accountLimits: AccountLimits;
  committee: () => { committee: WebCommittee | null; reason: string; matched: boolean };
  market: () => MarketSnapshot; health: () => HealthSnapshot; room: () => RoomSnapshot; pitch: (pitchId: string) => RoomPitch | null;
  accounts: () => { counts: { hour: number; day: number; total: number }; asOf: number | null };
  challenges: { issue(bits: number): { id: string; salt: string; bits: number; expiresAt: number; mac: string; serverTimeMs: number } };
  onboarding: { create(input: VisitorInput): Promise<{ accountId: string }> };
  relay: { submit(bytes: Uint8Array, ip: string | null): Promise<{ transactionId: string; sequence: number }> };
};

const BODY_LIMIT = 16 * 1024;
const security = {
  "content-security-policy": "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
};

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...security });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const declared = Number(request.headers["content-length"] ?? 0);
  if (declared > BODY_LIMIT) throw new ServiceError("request too large", 413);
  const chunks: Buffer[] = []; let size = 0;
  for await (const part of request) { const data = Buffer.from(part); size += data.length; if (size > BODY_LIMIT) throw new ServiceError("request too large", 413); chunks.push(data); }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new ServiceError("invalid JSON", 400); }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ServiceError("invalid JSON", 400);
  return value as Record<string, unknown>;
}

export function createApp(deps: AppDeps): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  const committeeView = (): CommitteeView => {
    const watched = deps.committee(); const market = deps.market(); const room = deps.room();
    const base = { ready: watched.committee !== null && watched.matched, reason: watched.reason, asOf: watched.committee?.resolvedAt ?? null, ...market, limits: room.limits, pitchRange: deps.pitchRange, accountLimits: deps.accountLimits };
    if (watched.committee === null) return base;
    const { members, treasuryAccountId, topics } = watched.committee;
    return { ...base, committee: { treasuryAccountId, topics, members: members.map((member) => ({ name: member.name, label: member.label, vendor: member.vendor, model: member.model, hederaAccount: member.hederaAccount, hederaPubkey: member.hederaPubkey, agentContext: member.agentContext.slice(0, 600), ...(member.lastVerdict === undefined ? {} : { lastVerdict: member.lastVerdict }), ...(member.resolver === undefined ? {} : { resolver: member.resolver }) })) } };
  };
  const ready = (): void => { const watched = deps.committee(); if (watched.committee === null || !watched.matched) throw new ServiceError(`room is not ready: ${watched.reason}`, 503); };

  return async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost"); const path = url.pathname; const now = deps.nowMs();
      if (request.method !== "GET" && request.method !== "POST") throw new ServiceError("method not allowed", 405);
      const ip = clientAddress(request.socket.remoteAddress, request.headers["x-forwarded-for"]?.toString(), deps.trustedProxies);
      if (path.startsWith("/api/") && !deps.apiLimiter.take(ipLimitKey(ip) ?? ip ?? "unknown", now)) throw new ServiceError("rate limited", 429);

      if (request.method === "GET") {
        if (path === "/api/time") return send(response, 200, { serverTimeMs: now });
        if (path === "/api/health") { const snapshot = deps.health(); return send(response, snapshot.ok ? 200 : 503, snapshot); }
        if (path === "/api/committee") return send(response, 200, committeeView());
        if (path === "/api/room") return send(response, 200, deps.room());
        if (path === "/api/stats") {
          const room = deps.room(); const accounts = deps.accounts();
          return send(response, 200, { accounts: accounts.asOf === null ? null : accounts.counts.total, accountsToday: accounts.counts.day, uniquePayers: room.uniquePayers, requests: room.requests, pitches: room.schedules, executed: room.executed, rejected: room.rejected, asOf: room.asOf });
        }
        if (path.startsWith("/api/pitch/")) {
          const id = path.slice("/api/pitch/".length); const pitch = /^[a-z0-9-]{8,64}$/.test(id) ? deps.pitch(id) : null;
          return pitch === null ? send(response, 404, { error: "pitch not found" }) : send(response, 200, pitch);
        }
        if (!path.startsWith("/api/")) {
          const file = await readStatic(deps.publicDir, path);
          if (file !== null) { response.writeHead(200, { "content-type": file.type, "cache-control": "no-cache", ...security }); response.end(file.body); return; }
        }
        return send(response, 404, { error: "not found" });
      }

      if (path === "/api/challenge") { ready(); return send(response, 200, deps.challenges.issue(deps.powBits)); }
      if (path === "/api/visitor") {
        ready(); const body = await readBody(request);
        const text = (key: string): string => { const value = body[key]; if (typeof value !== "string") throw new ServiceError(`${key} is required`, 400); return value; };
        if (!Number.isSafeInteger(body.expiresAt)) throw new ServiceError("expiresAt is required", 400);
        return send(response, 200, await deps.onboarding.create({ publicKey: text("publicKey"), challengeId: text("challengeId"), salt: text("salt"), mac: text("mac"), nonce: text("nonce"), expiresAt: body.expiresAt as number, ip }));
      }
      if (path === "/api/relay") {
        ready(); const body = await readBody(request); const txBytes = body.txBytes;
        if (typeof txBytes !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(txBytes)) throw new ServiceError("txBytes must be base64", 400);
        return send(response, 200, await deps.relay.submit(Buffer.from(txBytes, "base64"), ip));
      }
      return send(response, 404, { error: "not found" });
    } catch (cause) {
      if (cause instanceof ServiceError) return send(response, cause.status, { error: cause.message });
      console.error(`[web] request failed: ${cause instanceof Error ? cause.name : "unknown"}`);
      return send(response, 500, { error: "internal error" });
    }
  };
}
