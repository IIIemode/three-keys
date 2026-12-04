import { describe, expect, it } from "vitest";
import { validPow } from "@three-keys/domain";
import { GLOBAL_CREATIONS_KEY, Onboarding, type VisitorInput } from "./onboarding.js";
import { ServiceError } from "./errors.js";
import type { ChallengePort } from "./ports.js";
import { publicKeys, solvePow } from "./webTestKit.js";

const BITS = 4; const NOW = 1_000_000_000_000;

function harness(options: { perIp?: number; perHour?: number; perDay?: number; mirror?: { hour: number; day: number }; ipFile?: () => Promise<Record<string, number[]>>; hold?: boolean; failSaveOnce?: boolean; lookupFails?: boolean; mirrorLag?: boolean; countsFail?: boolean } = {}) {
  const created: string[] = []; const gates: Array<() => void> = []; let running = 0; let maxRunning = 0;
  const visitors = new Map<string, string>(); const onMirror = new Map<string, string>(); let failSave = options.failSaveOnce === true; let ips: Record<string, number[]> = {}; const usedChallenges = new Set<string>(); let authentic = true;
  const challenges: ChallengePort = { authentic: () => authentic, used: (id) => usedChallenges.has(id), markUsed: (id) => { usedChallenges.add(id); } };
  const onboarding = new Onboarding({
    sponsor: { createVisitor: async (key) => { running += 1; maxRunning = Math.max(maxRunning, running); if (options.hold) await new Promise<void>((resolve) => gates.push(resolve)); created.push(key); running -= 1; const id = `0.0.${5000 + created.length}`; onMirror.set(key, id); return id; } },
    lookup: { sponsoredAccountFor: async (key) => { if (options.lookupFails) throw new Error("mirror down"); return options.mirrorLag ? null : onMirror.get(key) ?? null; } },
    visitors: { accountFor: async (key) => visitors.get(key) ?? null, save: async (key, id) => { if (failSave) { failSave = false; throw new ServiceError("web state unavailable", 503); } visitors.set(key, id); }, hasAccount: async (id) => [...visitors.values()].includes(id) },
    ips: { read: options.ipFile ?? (async () => structuredClone(ips)), save: async (value) => { ips = structuredClone(value); } },
    counts: { read: async () => { if (options.countsFail) throw new ServiceError("account limits not loaded yet", 503); return { ...(options.mirror ?? { hour: 0, day: 0 }), total: 0 }; } },
    challenges, clock: { nowMs: () => NOW }, accountsPerHour: options.perHour ?? 6, accountsPerDay: options.perDay ?? 30, accountsPerIpPerDay: options.perIp ?? 3, powBits: BITS, exemptProxies: [],
  });
  let counter = 0;
  const input = (overrides: Partial<VisitorInput> = {}): VisitorInput => {
    const publicKey = overrides.publicKey ?? publicKeys[counter++ % publicKeys.length]!; const salt = overrides.salt ?? `salt-${counter}`;
    return { publicKey, challengeId: `challenge-${counter}-${Math.random()}`, salt, expiresAt: NOW + 300_000, mac: "mac", nonce: solvePow(salt, publicKey, BITS), ip: "203.0.113.9", ...overrides };
  };
  return { onboarding, created, input, visitors, gates, maxRunning: () => maxRunning, setAuthentic: (value: boolean) => { authentic = value; }, ips: () => ips, usedChallenges };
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
  it("writes the key and IP files only after the sponsor returned an account", async () => {
    const h = harness({ hold: true }); const pending = h.onboarding.create(h.input({ publicKey: publicKeys[7]! }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(h.visitors.size).toBe(0); expect(h.ips()).toEqual({});
    h.gates.shift()!(); await pending;
    expect(h.visitors.get(publicKeys[7]!)).toMatch(/^0\.0\.\d+$/); expect(Object.keys(h.ips()).sort()).toEqual([GLOBAL_CREATIONS_KEY, "203.0.113.9"]);
  });
  it("9a. returns the account an earlier attempt created when its record was lost, and creates no second one", async () => {
    const h = harness({ failSaveOnce: true }); const key = publicKeys[9]!;
    expect(await rejection(h.onboarding.create(h.input({ publicKey: key })))).toMatchObject({ status: 503 });
    expect(h.created).toEqual([key]);
    expect(await h.onboarding.create(h.input({ publicKey: key }))).toEqual({ accountId: "0.0.5001" });
    expect(h.created).toEqual([key]); expect(h.visitors.get(key)).toBe("0.0.5001");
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
  it("leaves no record when the sponsor fails", async () => {
    const h = harness(); const failing = new Onboarding({ ...(h.onboarding as unknown as { deps: ConstructorParameters<typeof Onboarding>[0] }).deps, sponsor: { createVisitor: async () => { throw new ServiceError("account creation failed", 503); } } });
    expect(await rejection(failing.create(h.input({ publicKey: publicKeys[8]! })))).toMatchObject({ status: 503 });
    expect(h.visitors.size).toBe(0); expect(h.ips()).toEqual({});
  });
});
