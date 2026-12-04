import { describe, expect, it } from "vitest";
import { validPow } from "@three-keys/domain";
import { ATTEMPT_WINDOW_MS, GLOBAL_CREATIONS_KEY, Onboarding, type VisitorInput } from "./onboarding.js";
import { ServiceError } from "./errors.js";
import type { ChallengePort, CreateAttempt } from "./ports.js";
import { publicKeys, solvePow } from "./webTestKit.js";

const BITS = 4; const NOW = 1_000_000_000_000;

function harness(options: { perIp?: number; perHour?: number; perDay?: number; mirror?: { hour: number; day: number }; ipFile?: () => Promise<Record<string, number[]>>; hold?: boolean; failSaveOnce?: boolean; lookupFails?: boolean; mirrorLag?: boolean; countsFail?: boolean; receipt?: "ok" | "lost" | "failed"; txLookupFails?: boolean } = {}) {
  const created: string[] = []; const gates: Array<() => void> = []; let running = 0; let maxRunning = 0; let now = NOW; const sentTransactions: string[] = [];
  const mode = { lag: options.mirrorLag === true, receipt: options.receipt ?? "ok", keyIndex: true, mirrorSec: null as bigint | null, latestFails: false, successWithoutAccount: false };
  const visitors = new Map<string, string>(); const attempts = new Map<string, CreateAttempt>(); const onMirror = new Map<string, string>(); const txOnMirror = new Map<string, { result: string; accountId: string | null }>();
  let failSave = options.failSaveOnce === true; let ips: Record<string, number[]> = {}; const usedChallenges = new Set<string>(); let authentic = true; let nextTx = 0;
  const challenges: ChallengePort = { authentic: () => authentic, used: (id) => usedChallenges.has(id), markUsed: (id) => { usedChallenges.add(id); } };
  const onboarding = new Onboarding({
    sponsor: {
      newTransactionId: () => `0.0.77@${1_000_000 + nextTx++}.000000001`,
      createVisitor: async (key, transactionId) => {
        running += 1; maxRunning = Math.max(maxRunning, running); sentTransactions.push(transactionId); if (options.hold) await new Promise<void>((resolve) => gates.push(resolve)); running -= 1;
        if (mode.receipt === "failed") { txOnMirror.set(transactionId, { result: "INSUFFICIENT_PAYER_BALANCE", accountId: null }); throw new ServiceError("account creation failed", 503); }
        created.push(key); const id = `0.0.${5000 + created.length}`; onMirror.set(key, id); txOnMirror.set(transactionId, { result: "SUCCESS", accountId: id });
        if (mode.receipt === "lost") throw new Error("receipt lost");
        return id;
      },
    },
    lookup: {
      sponsoredAccountFor: async (key) => { if (options.lookupFails) throw new Error("mirror down"); return mode.lag || !mode.keyIndex ? null : onMirror.get(key) ?? null; },
      accountCreateResult: async (transactionId) => { if (options.txLookupFails) throw new Error("mirror down"); if (mode.successWithoutAccount) return { result: "SUCCESS", accountId: null }; return mode.lag ? null : txOnMirror.get(transactionId) ?? null; },
      // Unless a test pins it, the mirror is caught up: its newest record is one second past the clock.
      mirrorLatestSec: async () => { if (mode.latestFails) throw new Error("mirror down"); return mode.mirrorSec ?? BigInt(Math.floor(now / 1000)) + 1n; },
    },
    visitors: {
      accountFor: async (key) => visitors.get(key) ?? null, save: async (key, id) => { if (failSave) { failSave = false; throw new ServiceError("web state unavailable", 503); } visitors.set(key, id); attempts.delete(key); },
      attemptFor: async (key) => attempts.get(key) ?? null, beginAttempt: async (attempt) => { attempts.set(attempt.publicKey, attempt); }, clearAttempt: async (key) => { attempts.delete(key); },
      hasAccount: async (id) => [...visitors.values()].includes(id),
    },
    ips: { read: options.ipFile ?? (async () => structuredClone(ips)), save: async (value) => { ips = structuredClone(value); } },
    counts: { read: async () => { if (options.countsFail) throw new ServiceError("account limits not loaded yet", 503); return { ...(options.mirror ?? { hour: 0, day: 0 }), total: 0 }; } },
    challenges, clock: { nowMs: () => now }, accountsPerHour: options.perHour ?? 6, accountsPerDay: options.perDay ?? 30, accountsPerIpPerDay: options.perIp ?? 3, powBits: BITS, exemptProxies: [],
  });
  let counter = 0;
  const input = (overrides: Partial<VisitorInput> = {}): VisitorInput => {
    const publicKey = overrides.publicKey ?? publicKeys[counter++ % publicKeys.length]!; const salt = overrides.salt ?? `salt-${counter}`;
    return { publicKey, challengeId: `challenge-${counter}-${Math.random()}`, salt, expiresAt: NOW + 300_000, mac: "mac", nonce: solvePow(salt, publicKey, BITS), ip: "203.0.113.9", ...overrides };
  };
  return { onboarding, created, input, visitors, attempts, mode, sentTransactions, advance: (ms: number) => { now += ms; }, gates, maxRunning: () => maxRunning, setAuthentic: (value: boolean) => { authentic = value; }, ips: () => ips, usedChallenges };
}
const rejection = async (promise: Promise<unknown>): Promise<ServiceError> => { try { await promise; } catch (error) { return error as ServiceError; } throw new Error("expected a rejection"); };

describe("Onboarding order of checks", () => {
  it("1. rejects a malformed or off-curve public key before touching storage or the sponsor", async () => {
    const h = harness(); const error = await rejection(h.onboarding.create(h.input({ publicKey: `02${"00".repeat(32)}`, nonce: "0" })));
    expect(error).toMatchObject({ status: 400, message: "invalid public key" }); expect(h.created).toEqual([]);
  });
  it("2. returns the same account for a key that already has one, without a challenge or any limit", async () => {
    const h = harness({ perIp: 1 }); const first = await h.onboarding.create(h.input({ publicKey: publicKeys[0]! }));
    h.setAuthentic(false);
    const again = await h.onboarding.create({ ...h.input({ publicKey: publicKeys[0]! }), mac: "garbage", nonce: "nope" });
    expect(again).toEqual(first); expect(h.created).toHaveLength(1);
  });
  it("3a. rejects a challenge whose HMAC is not ours", async () => {
    const h = harness(); h.setAuthentic(false);
    expect(await rejection(h.onboarding.create(h.input()))).toMatchObject({ status: 400, message: "invalid challenge" }); expect(h.created).toEqual([]);
  });
  it("3b. rejects an expired challenge", async () => {
    const h = harness();
    expect(await rejection(h.onboarding.create(h.input({ expiresAt: NOW - 1 })))).toMatchObject({ status: 400, message: "expired challenge" }); expect(h.created).toEqual([]);
  });
  it("4. rejects a proof of work that does not bind the key", async () => {
    const h = harness(); const input = h.input({ publicKey: publicKeys[1]! }); let bad = 0; while (validPow(input.salt, input.publicKey, String(bad), BITS)) bad += 1;
    expect(await rejection(h.onboarding.create({ ...input, nonce: String(bad) }))).toMatchObject({ status: 400, message: "proof of work failed" }); expect(h.created).toEqual([]);
  });
  it("5. lets a challenge be used once", async () => {
    const h = harness(); const first = h.input({ publicKey: publicKeys[2]! });
    await h.onboarding.create(first);
    const replay = { ...first, publicKey: publicKeys[3]!, nonce: solvePow(first.salt, publicKeys[3]!, BITS) };
    expect(await rejection(h.onboarding.create(replay))).toMatchObject({ status: 400, message: "challenge already used" });
  });
  it("5b. lets only one of two parallel requests claim the same challenge", async () => {
    const h = harness(); const shared = h.input({ publicKey: publicKeys[4]! });
    const results = await Promise.allSettled([h.onboarding.create(shared), h.onboarding.create({ ...shared, publicKey: publicKeys[5]!, nonce: solvePow(shared.salt, publicKeys[5]!, BITS) })]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1); expect(h.created).toHaveLength(1);
  });
  it("6. limits accounts per client address per day", async () => {
    const h = harness({ perIp: 2 });
    await h.onboarding.create(h.input()); await h.onboarding.create(h.input());
    expect(await rejection(h.onboarding.create(h.input()))).toMatchObject({ status: 429, message: "IP account limit" });
  });
  it("6b. charges an IPv6 client by its /64 prefix", async () => {
    const h = harness({ perIp: 1 });
    await h.onboarding.create(h.input({ ip: "2001:db8:1:2::1" }));
    expect(await rejection(h.onboarding.create(h.input({ ip: "2001:db8:1:2:ffff::9" })))).toMatchObject({ status: 429, message: "IP account limit" });
  });
  it("6c. applies no per-IP quota to a private proxy address, only the global limits", async () => {
    const h = harness({ perIp: 1 });
    await h.onboarding.create(h.input({ ip: "172.20.0.1" })); await h.onboarding.create(h.input({ ip: "172.20.0.1" }));
    expect(h.created).toHaveLength(2); expect(Object.keys(h.ips())).toEqual([GLOBAL_CREATIONS_KEY]);
  });
  it("6d. answers 503 and creates nothing when the IP counter file is unreadable", async () => {
    const h = harness({ ipFile: async () => { throw new ServiceError("web state unavailable", 503); } });
    expect(await rejection(h.onboarding.create(h.input()))).toMatchObject({ status: 503 }); expect(h.created).toEqual([]);
  });
  it("7a. enforces the hourly account limit from the local file", async () => {
    const h = harness({ perHour: 2 });
    await h.onboarding.create(h.input({ ip: "198.51.100.1" })); await h.onboarding.create(h.input({ ip: "198.51.100.2" }));
    expect(await rejection(h.onboarding.create(h.input({ ip: "198.51.100.3" })))).toMatchObject({ status: 429, message: "account limit" });
  });
  it("7a2. counts creations by clients without an IP key against the global limits even when the mirror reads zero", async () => {
    const h = harness({ perHour: 2, perDay: 30, mirror: { hour: 0, day: 0 } });
    await h.onboarding.create(h.input({ ip: "172.20.0.1" })); await h.onboarding.create(h.input({ ip: null }));
    expect(await rejection(h.onboarding.create(h.input({ ip: "172.20.0.1" })))).toMatchObject({ status: 429, message: "account limit" }); expect(h.created).toHaveLength(2);
  });
  it("7b. trusts the mirror count when it is ahead of the local file", async () => {
    const h = harness({ perHour: 6, mirror: { hour: 6, day: 6 } });
    expect(await rejection(h.onboarding.create(h.input()))).toMatchObject({ status: 429, message: "account limit" }); expect(h.created).toEqual([]);
  });
  it("7c. enforces the daily account limit from the mirror", async () => {
    const h = harness({ perDay: 30, mirror: { hour: 0, day: 30 } });
    expect(await rejection(h.onboarding.create(h.input()))).toMatchObject({ status: 429, message: "account limit" });
  });
  it("7c2. answers 503 and creates nothing when the account limits cannot be read", async () => {
    const h = harness({ countsFail: true });
    expect(await rejection(h.onboarding.create(h.input()))).toMatchObject({ status: 503, message: "account limits not loaded yet" }); expect(h.created).toEqual([]);
  });
  it("9m. lets the retry of a lost-receipt attempt reach its settlement at the per-IP limit instead of a 429", async () => {
    const h = harness({ receipt: "lost", perIp: 1 }); const key = publicKeys[2]!;
    await rejection(h.onboarding.create(h.input({ publicKey: key }))); expect(h.created).toEqual([key]);
    h.mode.receipt = "ok";
    expect(await h.onboarding.create(h.input({ publicKey: key }))).toEqual({ accountId: "0.0.5001" });
    expect(h.created).toEqual([key]); expect(h.sentTransactions).toHaveLength(1);
  });
  it("7e. does not count the creation in progress twice: it is already in the journal", async () => {
    const h = harness({ perHour: 2, hold: true });
    const one = h.onboarding.create(h.input({ ip: "198.51.100.1" }));
    while (h.gates.length < 1) await new Promise((resolve) => setTimeout(resolve, 1));
    const two = h.onboarding.create(h.input({ ip: "198.51.100.2" }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    h.gates.splice(0).forEach((open) => open()); await one;
    while (h.gates.length < 1) await new Promise((resolve) => setTimeout(resolve, 1));
    h.gates.splice(0).forEach((open) => open());
    expect(await two).toEqual({ accountId: "0.0.5002" });
  });
  it("7d. counts creations still in flight against the global limit", async () => {
    const h = harness({ perHour: 2, hold: true });
    const one = h.onboarding.create(h.input({ ip: "198.51.100.1" })); const two = h.onboarding.create(h.input({ ip: "198.51.100.2" }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await rejection(h.onboarding.create(h.input({ ip: "198.51.100.3" })))).toMatchObject({ status: 429, message: "account limit" });
    while (h.gates.length < 1) await new Promise((resolve) => setTimeout(resolve, 1));
    h.gates.splice(0).forEach((open) => open()); await one;
    while (h.gates.length < 1) await new Promise((resolve) => setTimeout(resolve, 1));
    h.gates.splice(0).forEach((open) => open()); await two;
  });
  it("8. serializes creation and answers 429 beyond five waiting requests", async () => {
    const h = harness({ hold: true, perHour: 100, perDay: 100, perIp: 100 });
    const accepted = Array.from({ length: 5 }, (_, index) => h.onboarding.create(h.input({ ip: `198.51.100.${index + 1}` })));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await rejection(h.onboarding.create(h.input({ ip: "198.51.100.99" })))).toMatchObject({ status: 429, message: "creation queue full" });
    for (let done = 0; done < 5; done += 1) { while (h.gates.length === 0) await new Promise((resolve) => setTimeout(resolve, 1)); h.gates.shift()!(); }
    await Promise.all(accepted);
    expect(h.maxRunning()).toBe(1);
  });
  it("writes the key file only after the sponsor returned an account, and the attempt journal before the sponsor is called", async () => {
    const h = harness({ hold: true }); const pending = h.onboarding.create(h.input({ publicKey: publicKeys[7]! }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(h.visitors.size).toBe(0); expect(Object.keys(h.ips()).sort()).toEqual([GLOBAL_CREATIONS_KEY, "203.0.113.9"]);
    h.gates.shift()!(); await pending;
    expect(h.visitors.get(publicKeys[7]!)).toMatch(/^0\.0\.\d+$/); expect(Object.keys(h.ips()).sort()).toEqual([GLOBAL_CREATIONS_KEY, "203.0.113.9"]);
  });
  it("9a. finds by public key the account whose attempt record was lost too, and creates no second one", async () => {
    const h = harness({ failSaveOnce: true }); const key = publicKeys[9]!;
    expect(await rejection(h.onboarding.create(h.input({ publicKey: key })))).toMatchObject({ status: 503 });
    expect(h.created).toEqual([key]); h.attempts.clear();
    expect(await h.onboarding.create(h.input({ publicKey: key }))).toEqual({ accountId: "0.0.5001" });
    expect(h.created).toEqual([key]); expect(h.visitors.get(key)).toBe("0.0.5001");
  });
  it("9a2. settles by transaction id the account whose record was lost, and creates no second one", async () => {
    const h = harness({ failSaveOnce: true }); const key = publicKeys[9]!; h.mode.keyIndex = false;
    expect(await rejection(h.onboarding.create(h.input({ publicKey: key })))).toMatchObject({ status: 503 });
    expect(await h.onboarding.create(h.input({ publicKey: key }))).toEqual({ accountId: "0.0.5001" });
    expect(h.created).toEqual([key]); expect(h.visitors.get(key)).toBe("0.0.5001"); expect(h.attempts.size).toBe(0);
  });
  it("9b. answers 503 and creates nothing when the mirror lookup for an existing account fails", async () => {
    const h = harness({ lookupFails: true });
    expect(await rejection(h.onboarding.create(h.input({ publicKey: publicKeys[10]! })))).toMatchObject({ status: 503, message: "account lookup unavailable" }); expect(h.created).toEqual([]);
  });
  it("9c. creates one account when two requests for the same key wait in the queue", async () => {
    const h = harness({ hold: true, mirrorLag: true }); const key = publicKeys[11]!;
    const first = h.onboarding.create(h.input({ publicKey: key })); const second = h.onboarding.create(h.input({ publicKey: key }));
    await new Promise((resolve) => setTimeout(resolve, 5)); h.gates.shift()!();
    const results = await Promise.all([first, second]);
    expect(results[1]).toEqual(results[0]); expect(h.created).toEqual([key]);
  });
  it("9d. makes the attempt durable, with the transaction id the sponsor is then given, before the sponsor is called", async () => {
    const h = harness({ hold: true }); const key = publicKeys[0]!; const pending = h.onboarding.create(h.input({ publicKey: key }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(h.sentTransactions).toHaveLength(1); expect(h.attempts.get(key)).toEqual({ publicKey: key, transactionId: h.sentTransactions[0], startedAtMs: NOW });
    h.gates.shift()!(); await pending; expect(h.attempts.size).toBe(0);
  });
  it("9e. starts the attempt clock when the sponsor is about to be called, not when the request joined the queue", async () => {
    const h = harness({ hold: true, perIp: 100 }); const first = publicKeys[1]!; const second = publicKeys[2]!;
    const one = h.onboarding.create(h.input({ publicKey: first })); const two = h.onboarding.create(h.input({ publicKey: second }));
    await new Promise((resolve) => setTimeout(resolve, 5)); h.advance(100_000); h.gates.shift()!(); await one;
    while (h.gates.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    expect(h.attempts.get(second)?.startedAtMs).toBe(NOW + 100_000); h.gates.shift()!(); await two;
  });
  it("9f. keeps retrying out of a second payment while a lost-receipt creation is not yet on the mirror, then returns its account once it is", async () => {
    const h = harness({ receipt: "lost", mirrorLag: true }); const key = publicKeys[3]!;
    await rejection(h.onboarding.create(h.input({ publicKey: key }))); expect(h.created).toEqual([key]);
    h.advance(30_000);
    expect(await rejection(h.onboarding.create(h.input({ publicKey: key })))).toMatchObject({ status: 503, message: "account creation still settling, retry in a minute" });
    expect(h.created).toEqual([key]); expect(h.sentTransactions).toHaveLength(1);
    h.mode.lag = false; h.mode.keyIndex = false;
    expect(await h.onboarding.create(h.input({ publicKey: key }))).toEqual({ accountId: "0.0.5001" });
    expect(h.created).toEqual([key]); expect(h.visitors.get(key)).toBe("0.0.5001"); expect(h.attempts.size).toBe(0);
  });
  it("9g. allows a new creation once an unseen attempt is older than the transaction's lifetime, and not a moment before", async () => {
    const h = harness({ receipt: "lost", mirrorLag: true }); const key = publicKeys[4]!;
    await rejection(h.onboarding.create(h.input({ publicKey: key }))); const firstTransaction = h.sentTransactions[0];
    h.advance(ATTEMPT_WINDOW_MS - 1);
    expect(await rejection(h.onboarding.create(h.input({ publicKey: key })))).toMatchObject({ status: 503, message: "account creation still settling, retry in a minute" });
    h.advance(1); h.mode.receipt = "ok";
    expect(await h.onboarding.create(h.input({ publicKey: key }))).toEqual({ accountId: "0.0.5002" });
    expect(h.sentTransactions).toHaveLength(2); expect(h.sentTransactions[1]).not.toBe(firstTransaction);
  });
  it("9h. allows a new creation at once when the mirror shows the earlier transaction failed", async () => {
    const h = harness({ receipt: "failed" }); const key = publicKeys[5]!;
    expect(await rejection(h.onboarding.create(h.input({ publicKey: key })))).toMatchObject({ status: 503, message: "account creation failed" });
    h.mode.receipt = "ok";
    expect(await h.onboarding.create(h.input({ publicKey: key }))).toEqual({ accountId: "0.0.5001" });
    expect(h.sentTransactions).toHaveLength(2); expect(h.created).toEqual([key]);
  });
  it("9i. answers 503 and creates nothing when the mirror cannot say what became of an earlier attempt", async () => {
    const h = harness({ receipt: "lost", txLookupFails: true }); const key = publicKeys[6]!;
    await rejection(h.onboarding.create(h.input({ publicKey: key })));
    expect(await rejection(h.onboarding.create(h.input({ publicKey: key })))).toMatchObject({ status: 503, message: "account lookup unavailable" }); expect(h.sentTransactions).toHaveLength(1);
  });
  it("keeps no key record when the sponsor fails, but the attempt stays in the journal", async () => {
    const h = harness(); const failing = new Onboarding({ ...(h.onboarding as unknown as { deps: ConstructorParameters<typeof Onboarding>[0] }).deps, sponsor: { newTransactionId: () => "0.0.77@1.000000001", createVisitor: async () => { throw new ServiceError("account creation failed", 503); } } });
    expect(await rejection(failing.create(h.input({ publicKey: publicKeys[8]! })))).toMatchObject({ status: 503 });
    expect(h.visitors.size).toBe(0); expect(h.ips()[GLOBAL_CREATIONS_KEY]).toHaveLength(1);
  });
  it("10a. counts parallel creations of one client address against its daily limit: five at once with a limit of three create exactly three", async () => {
    const h = harness({ perIp: 3, perHour: 100, perDay: 100 });
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => h.onboarding.create(h.input({ ip: "198.51.100.7" }))));
    expect(h.created).toHaveLength(3); expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(3);
    const refused = results.filter((item): item is PromiseRejectedResult => item.status === "rejected");
    expect(refused.map((item) => (item.reason as ServiceError).message)).toEqual(["IP account limit", "IP account limit"]);
    expect(h.ips()["198.51.100.7"]).toHaveLength(3);
  });
  it("10b. counts a creation with an unknown outcome against the global limit while the mirror still reads zero", async () => {
    const h = harness({ perHour: 1, receipt: "lost", mirrorLag: true, mirror: { hour: 0, day: 0 } });
    await rejection(h.onboarding.create(h.input({ ip: "198.51.100.1" }))); expect(h.created).toHaveLength(1);
    expect(await rejection(h.onboarding.create(h.input({ ip: "198.51.100.2" })))).toMatchObject({ status: 429, message: "account limit" }); expect(h.created).toHaveLength(1);
  });
  it("10c. counts a creation found later by its transaction id once, not twice", async () => {
    const h = harness({ receipt: "lost", mirrorLag: true }); const key = publicKeys[9]!;
    await rejection(h.onboarding.create(h.input({ publicKey: key })));
    h.mode.lag = false; h.mode.keyIndex = false;
    expect(await h.onboarding.create(h.input({ publicKey: key }))).toEqual({ accountId: "0.0.5001" });
    expect(h.ips()[GLOBAL_CREATIONS_KEY]).toHaveLength(1); expect(h.ips()["203.0.113.9"]).toHaveLength(1);
  });
  it("9j. keeps a retry out of a second payment after the window while the mirror has not yet imported records past it, and allows it once it has", async () => {
    const h = harness({ receipt: "lost", mirrorLag: true }); const key = publicKeys[6]!;
    await rejection(h.onboarding.create(h.input({ publicKey: key }))); const startedSec = BigInt(NOW / 1000);
    h.advance(ATTEMPT_WINDOW_MS); h.mode.receipt = "ok"; h.mode.mirrorSec = startedSec + 180n;
    expect(await rejection(h.onboarding.create(h.input({ publicKey: key })))).toMatchObject({ status: 503, message: "account creation still settling, retry in a minute" });
    expect(h.sentTransactions).toHaveLength(1);
    h.mode.mirrorSec = startedSec + 181n;
    expect(await h.onboarding.create(h.input({ publicKey: key }))).toEqual({ accountId: "0.0.5002" });
    expect(h.sentTransactions).toHaveLength(2);
  });
  it("9k. answers 503 and pays nothing when the mirror's freshness cannot be read after the window", async () => {
    const h = harness({ receipt: "lost", mirrorLag: true }); const key = publicKeys[7]!;
    await rejection(h.onboarding.create(h.input({ publicKey: key }))); h.advance(ATTEMPT_WINDOW_MS); h.mode.latestFails = true;
    expect(await rejection(h.onboarding.create(h.input({ publicKey: key })))).toMatchObject({ status: 503, message: "account lookup unavailable" }); expect(h.sentTransactions).toHaveLength(1);
  });
  it("9l. never writes a visitor record without an account when the mirror reports SUCCESS with no account id", async () => {
    const h = harness({ receipt: "lost", mirrorLag: true }); const key = publicKeys[8]!;
    await rejection(h.onboarding.create(h.input({ publicKey: key })));
    h.mode.lag = false; h.mode.keyIndex = false; h.advance(1000);
    h.mode.successWithoutAccount = true;
    expect(await rejection(h.onboarding.create(h.input({ publicKey: key })))).toMatchObject({ status: 503, message: "account lookup unavailable" });
    expect(h.visitors.has(key)).toBe(false); expect(h.sentTransactions).toHaveLength(1);
  });
});
