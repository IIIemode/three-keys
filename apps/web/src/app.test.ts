import { request as httpRequest, createServer, type Server } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RoomIndexer, ServiceError, SlidingWindowLimiter, type HealthSnapshot, type MirrorPort, type VisitorInput } from "@three-keys/application";
import { createApp, type AppDeps } from "./app.js";

const NOW = 2_000_000_000_000; const SEC = NOW / 1000;
const members = ["claude", "gpt", "gemini"].map((label, index) => ({ name: `${label}.threekeys.eth`, label, hederaPubkey: `02${String(index).repeat(64)}`, hederaAccount: `0.0.${100 + index}`, vendor: label, model: "m", agentContext: "x".repeat(900), lastVerdict: "yes: pitch-aaaaaaaa", resolver: "0x00000000000000000000000000000000000000aa" }));
const committee = { members, treasuryAccountId: "0.0.50", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3", heartbeats: "0.0.4" }, resolvedAt: NOW - 1000 };
const okHealth: HealthSnapshot = { ok: true, asOf: NOW, checks: { ensCommittee: { ok: true, detail: "fine" } } };
const room = { asOf: NOW, open: null, pitches: [], requests: 0, uniquePayers: 0, schedules: 0, executed: 0, rejected: 0, limits: { schedulesLastHour: 0, maxSchedulesPerHour: 8, schedulesToday: 0, maxSchedulesPerDay: 30, maxProposalsPerPayerPerDay: 3, treasurySpentTodayTinybar: "0", dailyCapTinybar: "1", nextSlotAtMs: null, maxRequestAgeSec: 300 } };

let servers: Server[] = [];
afterEach(() => { servers.forEach((server) => server.close()); servers = []; });

async function boot(over: Partial<AppDeps> = {}, publicDir?: string) {
  const seen: VisitorInput[] = []; const relayed: Array<{ bytes: Uint8Array; ip: string | null }> = [];
  const deps: AppDeps = {
    nowMs: () => NOW, publicDir: publicDir ?? "/nonexistent", trustedProxies: ["127.0.0.0/8"], powBits: 18, pitchRange: { minTinybar: "100000000", maxTinybar: "200000000" }, accountLimits: { perDay: 17, perHour: 4, perAddressPerDay: 2 }, apiLimiter: new SlidingWindowLimiter(1000, 60_000),
    committee: () => ({ committee, reason: "ready", matched: true }), market: () => ({ treasury: { hbar: "100.00", usdc: "1.00", sauce: "2.00", asOf: NOW }, peg: null, stress: null }),
    health: () => okHealth, room: () => room, pitch: () => null, accounts: () => ({ counts: { hour: 1, day: 2, total: 3 }, asOf: NOW }),
    challenges: { issue: (bits) => ({ id: "id", salt: "salt", bits, expiresAt: NOW + 300_000, mac: "mac", serverTimeMs: NOW }) },
    onboarding: { create: async (input) => { seen.push(input); return { accountId: "0.0.99" }; } },
    relay: { submit: async (bytes, ip) => { relayed.push({ bytes, ip }); return { transactionId: "0.0.8@1.1", sequence: 7 }; } }, ...over,
  };
  const server = createServer((req, res) => void createApp(deps)(req, res)); servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  /** Raw HTTP so the path reaches the server exactly as written, with no client-side normalization. */
  const call = (method: string, path: string, body?: string, headers: Record<string, string> = {}) => new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers: body === undefined ? headers : { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers } }, (res) => { let text = ""; res.on("data", (chunk) => { text += chunk; }); res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text })); });
    req.on("error", reject); if (body !== undefined) req.write(body); req.end();
  });
  return { call, seen, relayed };
}

describe("HTTP shell", () => {
  it("sends the security headers and no-store on JSON", async () => {
    const { call } = await boot(); const response = await call("GET", "/api/time");
    expect(response.status).toBe(200); expect(JSON.parse(response.text)).toEqual({ serverTimeMs: NOW });
    expect(response.headers["cache-control"]).toBe("no-store"); expect(response.headers["x-content-type-options"]).toBe("nosniff"); expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["content-security-policy"]).toBe("default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  });
  it("answers 404 for an unknown path and 405 for methods other than GET and POST", async () => {
    const { call } = await boot();
    expect((await call("GET", "/nope")).status).toBe(404); expect((await call("GET", "/api/nope")).status).toBe(404); expect((await call("DELETE", "/api/time")).status).toBe(405); expect((await call("PUT", "/api/relay", "{}")).status).toBe(405);
  });
  it("answers 413 for a body above 16 KB and 400 for invalid JSON", async () => {
    const { call, relayed } = await boot();
    expect((await call("POST", "/api/relay", JSON.stringify({ txBytes: "A".repeat(17_000) }))).status).toBe(413);
    expect((await call("POST", "/api/relay", "{nope")).status).toBe(400); expect(relayed).toEqual([]);
  });
  it("answers 429 once a client address exceeds its API budget", async () => {
    const { call } = await boot({ apiLimiter: new SlidingWindowLimiter(3, 60_000) });
    const statuses = []; for (let i = 0; i < 5; i += 1) statuses.push((await call("GET", "/api/time")).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
  });
  it("charges the budget to the forwarded client behind a trusted proxy", async () => {
    const { call } = await boot({ apiLimiter: new SlidingWindowLimiter(1, 60_000) });
    expect((await call("GET", "/api/time", undefined, { "x-forwarded-for": "203.0.113.1" })).status).toBe(200); expect((await call("GET", "/api/time", undefined, { "x-forwarded-for": "203.0.113.2" })).status).toBe(200); expect((await call("GET", "/api/time", undefined, { "x-forwarded-for": "203.0.113.1" })).status).toBe(429);
  });
  it("maps a service error to its status and hides an unexpected one", async () => {
    const { call } = await boot({ onboarding: { create: async () => { throw new ServiceError("account limit", 429); } } });
    const limited = await call("POST", "/api/visitor", JSON.stringify({ publicKey: "a", challengeId: "b", salt: "c", mac: "d", nonce: "e", expiresAt: 1 })); expect(limited.status).toBe(429); expect(JSON.parse(limited.text)).toEqual({ error: "account limit" });
    const broken = await boot({ onboarding: { create: async () => { throw new Error("secret detail /etc/key"); } } });
    const failed = await broken.call("POST", "/api/visitor", JSON.stringify({ publicKey: "a", challengeId: "b", salt: "c", mac: "d", nonce: "e", expiresAt: 1 })); expect(failed.status).toBe(500); expect(failed.text).toBe('{"error":"internal error"}');
  });
});

describe("static files", () => {
  async function site() {
    const base = await mkdtemp(join(tmpdir(), "three-keys-site-")); const publicDir = join(base, "public");
    await mkdir(join(publicDir, "dist"), { recursive: true }); await writeFile(join(publicDir, "index.html"), "<!doctype html><title>x</title>"); await writeFile(join(publicDir, "app.css"), "body{}"); await writeFile(join(publicDir, "dist", "client.js"), "console.log(1)"); await writeFile(join(base, "secret.txt"), "TOP SECRET"); await writeFile(join(publicDir, "secret.txt"), "ALSO SECRET");
    return publicDir;
  }
  it("serves the page, the stylesheet and the built client with explicit content types", async () => {
    const { call } = await boot({}, await site());
    const page = await call("GET", "/"); expect(page.status).toBe(200); expect(page.headers["content-type"]).toBe("text/html; charset=utf-8"); expect(page.headers["content-security-policy"]).toContain("script-src 'self'");
    expect((await call("GET", "/app.css")).headers["content-type"]).toBe("text/css; charset=utf-8"); expect((await call("GET", "/dist/client.js")).headers["content-type"]).toBe("text/javascript; charset=utf-8");
  });
  it("answers 404 for every path-traversal spelling and never leaks the file", async () => {
    const { call } = await boot({}, await site());
    for (const path of ["/dist/../secret.txt", "/dist/../../secret.txt", "/dist/%2e%2e/secret.txt", "/dist/..%2fsecret.txt", "/dist/%2e%2e%2f%2e%2e%2fsecret.txt", "/../secret.txt", "/dist//secret.txt", "/dist/.", "/secret.txt", "/index.html", "/dist/missing.js", "/dist/client.js%00.png"]) {
      const response = await call("GET", path); expect(response.status, path).toBe(404); expect(response.text, path).not.toContain("SECRET");
    }
  });
  it("does not serve static files for POST or inside the API namespace", async () => {
    const { call } = await boot({}, await site()); expect((await call("GET", "/api/app.css")).status).toBe(404); expect((await call("POST", "/app.css", "{}")).status).toBe(404);
  });
});

describe("snapshots", () => {
  it("answers health 200 when ok and 503 with the failing checks otherwise", async () => {
    const bad: HealthSnapshot = { ok: false, asOf: NOW, checks: { balances: { ok: false, detail: "gpt fee account below 5 HBAR" } } };
    expect((await (await boot()).call("GET", "/api/health")).status).toBe(200);
    const response = await (await boot({ health: () => bad })).call("GET", "/api/health"); expect(response.status).toBe(503); expect(JSON.parse(response.text)).toEqual(bad);
  });
  it("answers 503 for health when the committee does not match the treasury", async () => {
    const mismatch: HealthSnapshot = { ok: false, asOf: NOW, checks: { ensCommittee: { ok: false, detail: "committee keys differ from treasury keys" } } };
    expect((await (await boot({ health: () => mismatch })).call("GET", "/api/health")).status).toBe(503);
  });
  it("describes the committee with trimmed personas, market, and proposer limits", async () => {
    const body = JSON.parse((await (await boot()).call("GET", "/api/committee")).text);
    expect(body).toMatchObject({ ready: true, treasury: { hbar: "100.00" }, limits: { maxSchedulesPerHour: 8 }, committee: { treasuryAccountId: "0.0.50", topics: { requests: "0.0.1" } } });
    expect(body.committee.members[0].agentContext).toHaveLength(600); expect(body.committee.members[0]).toMatchObject({ lastVerdict: "yes: pitch-aaaaaaaa", resolver: expect.stringMatching(/^0x/) });
  });
  it("passes the sponsor's account quotas it was given to the committee view, so the page states the enforced numbers", async () => {
    const body = JSON.parse((await (await boot()).call("GET", "/api/committee")).text);
    expect(body.accountLimits).toEqual({ perDay: 17, perHour: 4, perAddressPerDay: 2 });
  });
  it("says not ready, with the reason, while there is no matching committee, and refuses onboarding and relay with 503", async () => {
    const { call, seen, relayed } = await boot({ committee: () => ({ committee: null, reason: "ENS unavailable", matched: false }) });
    expect(JSON.parse((await call("GET", "/api/committee")).text)).toMatchObject({ ready: false, reason: "ENS unavailable" });
    expect((await call("POST", "/api/challenge", "")).status).toBe(503);
    expect((await call("POST", "/api/visitor", JSON.stringify({ publicKey: "a", challengeId: "b", salt: "c", mac: "d", nonce: "e", expiresAt: 1 }))).status).toBe(503);
    expect((await call("POST", "/api/relay", JSON.stringify({ txBytes: "AAAA" }))).status).toBe(503); expect(seen).toEqual([]); expect(relayed).toEqual([]);
  });
  it("treats a committee that differs from the treasury as not ready", async () => {
    const { call } = await boot({ committee: () => ({ committee, reason: "committee keys differ from treasury keys", matched: false }) });
    expect(JSON.parse((await call("GET", "/api/committee")).text).ready).toBe(false); expect((await call("POST", "/api/relay", JSON.stringify({ txBytes: "AAAA" }))).status).toBe(503);
  });
  it("reports stats from the room and the sponsor's mirror counts", async () => {
    expect(JSON.parse((await (await boot()).call("GET", "/api/stats")).text)).toMatchObject({ accounts: 3, accountsToday: 2, uniquePayers: 0, pitches: 0, executed: 0, rejected: 0 });
  });
  it("answers 404 for an unknown or malformed pitch id", async () => {
    const { call } = await boot(); expect((await call("GET", "/api/pitch/pitch-zzzzzzzz")).status).toBe(404); expect((await call("GET", "/api/pitch/..%2fetc")).status).toBe(404);
  });
});

describe("write routes", () => {
  it("issues a challenge with the configured difficulty, without needing a request body", async () => {
    expect(JSON.parse((await (await boot()).call("POST", "/api/challenge")).text)).toMatchObject({ bits: 18, id: "id", serverTimeMs: NOW });
  });
  it("hands the visitor request and the forwarded client address to onboarding", async () => {
    const { call, seen } = await boot(); const body = { publicKey: "02ab", challengeId: "id", salt: "s", mac: "m", nonce: "7", expiresAt: 5 };
    expect(JSON.parse((await call("POST", "/api/visitor", JSON.stringify(body), { "x-forwarded-for": "203.0.113.7" })).text)).toEqual({ accountId: "0.0.99" });
    expect(seen).toEqual([{ ...body, ip: "203.0.113.7" }]);
  });
  it("rejects a visitor request with a missing field before onboarding", async () => {
    const { call, seen } = await boot(); expect((await call("POST", "/api/visitor", JSON.stringify({ publicKey: "02ab" }))).status).toBe(400); expect(seen).toEqual([]);
  });
  it("decodes the relay payload from base64 and passes the client address", async () => {
    const { call, relayed } = await boot(); const response = await call("POST", "/api/relay", JSON.stringify({ txBytes: Buffer.from([1, 2, 3]).toString("base64") }), { "x-forwarded-for": "203.0.113.7" });
    expect(JSON.parse(response.text)).toEqual({ transactionId: "0.0.8@1.1", sequence: 7 }); expect(relayed).toEqual([{ bytes: Buffer.from([1, 2, 3]), ip: "203.0.113.7" }]);
  });
  it("refuses a relay payload that is not base64", async () => {
    const { call, relayed } = await boot(); expect((await call("POST", "/api/relay", JSON.stringify({ txBytes: "not base64!" }))).status).toBe(400); expect((await call("POST", "/api/relay", JSON.stringify({ txBytes: 5 }))).status).toBe(400); expect(relayed).toEqual([]);
  });
});

describe("handlers never read the mirror node", () => {
  it("makes zero mirror calls across 100 requests to the room and pitch endpoints", async () => {
    const calls = { total: 0 };
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");
    const log: Record<string, any[]> = {
      r: [{ sequenceNumber: 1, consensusTimestamp: `${SEC - 60}.0`, payerAccountId: "0.0.9", messageBase64: encode({ pitchId: "pitch-aaaaaaaa", action: { kind: "swap", to: "USDC", amountTinybar: "100000000" }, thesis: "t" }), chunkTotal: 1 }],
      p: [{ sequenceNumber: 1, consensusTimestamp: `${SEC - 50}.0`, payerAccountId: "0.0.8", messageBase64: encode({ v: 1, pitchId: "pitch-aaaaaaaa", scheduleId: "0.0.900", bodyHash: "h", requestSeq: 1 }), chunkTotal: 1 }], v: [],
    };
    const real = { topicHeadSequence: async (topic: string) => log[topic]!.length, topicMessagesPage: async (topic: string, after: number) => log[topic]!.filter((m) => m.sequenceNumber > after), topicMessage: async () => null, treasuryOutflowLast24hTinybar: async () => 0n, getSchedule: async () => ({ scheduleId: "0.0.900", payerAccountId: "0.0.50", creatorAccountId: "0.0.60", memo: "", expirationSec: BigInt(SEC + 300), waitForExpiry: false, executedTimestamp: null, deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x" }) } as Record<string, (...args: never[]) => Promise<unknown>>;
    const mirror = new Proxy(real, { get: (target, name: string) => (...args: never[]) => { calls.total += 1; return target[name]!(...args); } }) as unknown as MirrorPort;
    const indexer = new RoomIndexer({ mirror, outcomes: { scheduledInnerResultAt: async () => { calls.total += 1; return null; } }, verifier: { verify: () => true }, committee: () => members, treasuryAccountId: () => "0.0.999", treasuryDebits: async () => [], topics: () => ({ requests: "r", proposals: "p", verdicts: "v" }), nowMs: () => NOW, maxRequestAgeSec: 300, limits: { maxSchedulesPerHour: 8, maxSchedulesPerDay: 30, maxProposalsPerPayerPerDay: 3, dailyCapTinybar: 1_000_000_000n, minPitchTinybar: 1n, maxPitchTinybar: 2n, maxRequestAgeSec: 300 } });
    await indexer.tick(); expect(indexer.pitch("pitch-aaaaaaaa")).not.toBeNull(); calls.total = 0;
    const { call } = await boot({ room: () => indexer.snapshot(), pitch: (id) => indexer.pitch(id) });
    for (let i = 0; i < 50; i += 1) { expect((await call("GET", "/api/room")).status).toBe(200); expect((await call("GET", "/api/pitch/pitch-aaaaaaaa")).status).toBe(200); }
    expect(calls.total).toBe(0);
  });
});
