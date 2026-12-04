import { describe, expect, it } from "vitest";
import { canonicalHeartbeatPayload } from "@three-keys/domain";
import { CommitteeWatcher, HealthMonitor } from "./health.js";
import type { CommitteeMember, NameServicePort, TopicMessage, TreasuryKey } from "./ports.js";
import { committeeMembers, fakeMirror, fakeSignature, fakeVerifier, topicMessage } from "./webTestKit.js";

const NOW = 2_000_000_000_000; const SEC = NOW / 1000; const HBAR = 100_000_000n;
const topics = { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3", heartbeats: "0.0.4" };
const treasuryKey: TreasuryKey = { kind: "threshold", threshold: 2, keys: committeeMembers.map((member) => member.hederaPubkey) };

function pulse(member: CommitteeMember, options: { ageSec?: number; signer?: CommitteeMember; payer?: string; skewSec?: number; agent?: string; sequence?: number } = {}): TopicMessage {
  const when = SEC - (options.ageSec ?? 30); const payload = { kind: "heartbeat" as const, agent: options.agent ?? member.label, atMs: (when + (options.skewSec ?? 0)) * 1000 };
  const sig = fakeSignature((options.signer ?? member).hederaPubkey, canonicalHeartbeatPayload(payload));
  return topicMessage(options.sequence ?? 1, { payload, sig }, { consensusTimestamp: `${when}.000000001`, payerAccountId: options.payer ?? member.hederaAccount });
}

function harness(options: { ens?: () => Promise<{ members: CommitteeMember[]; treasuryAccountId: string; topics: typeof topics }>; heartbeats?: TopicMessage[]; balances?: Record<string, bigint>; polledAt?: number | null; latestTx?: bigint; key?: TreasuryKey; now?: { value: number } } = {}) {
  const keyRef = { value: options.key ?? treasuryKey }; const clock = options.now ?? { value: NOW }; let ens = options.ens ?? (async () => ({ members: committeeMembers, treasuryAccountId: "0.0.50", topics }));
  const balances: Record<string, bigint> = { "0.0.700": 50n * HBAR, "0.0.701": 30n * HBAR, "0.0.50": 100n * HBAR, "0.0.100": 9n * HBAR, "0.0.101": 9n * HBAR, "0.0.102": 9n * HBAR, ...options.balances };
  const mirror = fakeMirror({ accountKey: async () => keyRef.value, latestTopicMessages: async () => options.heartbeats ?? committeeMembers.map((member, index) => pulse(member, { sequence: index + 1 })), accountBalanceTinybar: async (id) => balances[id] ?? 0n, treasuryBalanceTinybar: async (id) => balances[id] ?? 0n, latestTransactionTimestamp: async () => options.latestTx ?? BigInt(SEC - 5) });
  const names: NameServicePort = { readCommittee: () => ens() };
  const watcher = new CommitteeWatcher({ names: [names], mirror, parentName: "threekeys.eth", nowMs: () => clock.value });
  const monitor = new HealthMonitor({ mirror, watcher, verifier: fakeVerifier, nowMs: () => clock.value, mirrorPolledAt: () => options.polledAt === undefined ? clock.value - 3_000 : options.polledAt, sponsorAccountId: "0.0.700", operatorAccountId: "0.0.701", heartbeatMaxAgeSec: 540, sponsorMinHbar: 20, operatorMinHbar: 10, feeAccountMinHbar: 5, pitchMaxTinybar: 200_000_000n });
  return { watcher, monitor, clock, keyRef, setEns: (next: typeof ens) => { ens = next; } };
}
async function run(h: ReturnType<typeof harness>) { await h.watcher.tick(); await h.monitor.tick(); return h.monitor.snapshot(); }

describe("health ensCommittee", () => {
  it("is ok when the ENS committee equals the treasury threshold key", async () => {
    const snap = await run(harness()); expect(snap.checks.ensCommittee!.ok).toBe(true); expect(snap.ok).toBe(true);
  });
  it("fails at once when the committee differs from the treasury key", async () => {
    const snap = await run(harness({ key: { kind: "threshold", threshold: 2, keys: [committeeMembers[0]!.hederaPubkey, committeeMembers[1]!.hederaPubkey, "02".padEnd(66, "1")] } }));
    expect(snap.checks.ensCommittee!.ok).toBe(false); expect(snap.ok).toBe(false);
  });
  it("fails when the treasury key is a single key, not a 2-of-3 threshold", async () => {
    expect((await run(harness({ key: { kind: "single", key: committeeMembers[0]!.hederaPubkey } }))).checks.ensCommittee!.ok).toBe(false);
  });
  it("stays ok through an ENS outage while the last good value is fresh", async () => {
    const h = harness(); await run(h); h.setEns(async () => { throw new Error("rpc down"); }); h.clock.value += 600_000;
    expect((await run(h)).checks.ensCommittee!.ok).toBe(true);
  });
  it("fails once the last good ENS value is older than 15 minutes", async () => {
    const h = harness(); await run(h); h.setEns(async () => { throw new Error("rpc down"); }); h.clock.value += 901_000;
    expect((await run(h)).checks.ensCommittee!.ok).toBe(false);
  });
  it("fails when ENS has never answered", async () => {
    expect((await run(harness({ ens: async () => { throw new Error("rpc down"); } }))).checks.ensCommittee).toMatchObject({ ok: false, detail: "ENS unavailable" });
  });
  it("notices a treasury key change during an ENS outage", async () => {
    const h = harness(); await run(h); h.setEns(async () => { throw new Error("rpc down"); });
    h.keyRef.value = { kind: "single", key: committeeMembers[0]!.hederaPubkey };
    expect((await run(h)).checks.ensCommittee!.ok).toBe(false);
  });
});

describe("health mirror", () => {
  it("is ok when the indexer polled recently and the mirror's newest transaction is fresh", async () => { expect((await run(harness())).checks.mirror!.ok).toBe(true); });
  it("fails when the indexer has not polled the mirror in two minutes", async () => {
    expect((await run(harness({ polledAt: NOW - 121_000 }))).checks.mirror!.ok).toBe(false);
    expect((await run(harness({ polledAt: null }))).checks.mirror!.ok).toBe(false);
  });
  it("fails when the mirror's newest transaction is older than 120 seconds", async () => {
    expect((await run(harness({ latestTx: BigInt(SEC - 121) }))).checks.mirror!.ok).toBe(false);
  });
  it("fails when the mirror cannot be read", async () => {
    const h = harness(); (h.monitor as unknown as { deps: { mirror: { latestTransactionTimestamp(): Promise<bigint> } } }).deps.mirror.latestTransactionTimestamp = async () => { throw new Error("down"); };
    expect((await run(h)).checks.mirror!.ok).toBe(false);
  });
});

describe("health heartbeats", () => {
  it("is ok when every member's own fresh pulse is the newest, and reports age and sequence per agent", async () => {
    const check = (await run(harness())).checks.heartbeats!; expect(check.ok).toBe(true);
    expect(check.agents).toEqual([{ agent: "claude", ok: true, ageSec: 30, sequence: 1 }, { agent: "gpt", ok: true, ageSec: 30, sequence: 2 }, { agent: "gemini", ok: true, ageSec: 30, sequence: 3 }]);
  });
  it("does not count a pulse signed with another agent's key", async () => {
    const [claude, gpt, gemini] = committeeMembers as [CommitteeMember, CommitteeMember, CommitteeMember];
    const check = (await run(harness({ heartbeats: [pulse(claude, { sequence: 1 }), pulse(gpt, { sequence: 2, signer: claude }), pulse(gemini, { sequence: 3 })] }))).checks.heartbeats!;
    expect(check.ok).toBe(false); expect(check.agents![1]).toMatchObject({ agent: "gpt", ok: false });
  });
  it("does not count a pulse posted by another agent's fee account", async () => {
    const [claude, gpt, gemini] = committeeMembers as [CommitteeMember, CommitteeMember, CommitteeMember];
    const check = (await run(harness({ heartbeats: [pulse(claude, { sequence: 1 }), pulse(gpt, { sequence: 2, payer: claude.hederaAccount }), pulse(gemini, { sequence: 3 })] }))).checks.heartbeats!;
    expect(check.ok).toBe(false); expect(check.agents![1]).toMatchObject({ agent: "gpt", ok: false });
  });
  it("fails on a pulse older than the heartbeat window", async () => {
    const [claude, gpt, gemini] = committeeMembers as [CommitteeMember, CommitteeMember, CommitteeMember];
    const check = (await run(harness({ heartbeats: [pulse(claude, { sequence: 1 }), pulse(gpt, { sequence: 2, ageSec: 541 }), pulse(gemini, { sequence: 3 })] }))).checks.heartbeats!;
    expect(check.ok).toBe(false); expect(check.agents![1]).toMatchObject({ ok: false, ageSec: 541 });
  });
  it("fails when a pulse's own clock disagrees with consensus time by more than 120 seconds", async () => {
    const [claude, gpt, gemini] = committeeMembers as [CommitteeMember, CommitteeMember, CommitteeMember];
    expect((await run(harness({ heartbeats: [pulse(claude, { sequence: 1 }), pulse(gpt, { sequence: 2, skewSec: 121 }), pulse(gemini, { sequence: 3 })] }))).checks.heartbeats!.ok).toBe(false);
  });
  it("fails when a member has no pulse at all", async () => {
    const [claude, gpt] = committeeMembers as [CommitteeMember, CommitteeMember];
    expect((await run(harness({ heartbeats: [pulse(claude, { sequence: 1 }), pulse(gpt, { sequence: 2 })] }))).checks.heartbeats).toMatchObject({ ok: false, agents: [{ ok: true }, { ok: true }, { agent: "gemini", ok: false, ageSec: null, sequence: null }] });
  });
  it("lets a fresh authentic pulse stand next to spoofed ones", async () => {
    const [claude, gpt, gemini] = committeeMembers as [CommitteeMember, CommitteeMember, CommitteeMember];
    const spoof = pulse(gpt, { sequence: 9, signer: claude, ageSec: 1 });
    expect((await run(harness({ heartbeats: [spoof, pulse(claude, { sequence: 1 }), pulse(gpt, { sequence: 2 }), pulse(gemini, { sequence: 3 })] }))).checks.heartbeats!.ok).toBe(true);
  });
  it("fails when ENS publishes no heartbeats topic", async () => {
    const h = harness({ ens: async () => ({ members: committeeMembers, treasuryAccountId: "0.0.50", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" } as typeof topics }) });
    expect((await run(h)).checks.heartbeats).toMatchObject({ ok: false, detail: "ENS has no hcs-heartbeats topic" });
  });
});

describe("health balances", () => {
  it("is ok when every balance is above its floor", async () => { expect((await run(harness())).checks.balances!.ok).toBe(true); });
  it("fails when the sponsor is below its floor", async () => { expect((await run(harness({ balances: { "0.0.700": 19n * HBAR } }))).checks.balances!.ok).toBe(false); });
  it("fails when the proposer operator is below its floor", async () => { expect((await run(harness({ balances: { "0.0.701": 9n * HBAR } }))).checks.balances!.ok).toBe(false); });
  it("fails when the treasury cannot cover one maximum pitch plus 1 HBAR", async () => { expect((await run(harness({ balances: { "0.0.50": 2n * HBAR } }))).checks.balances!.ok).toBe(false); });
  it("fails and names the agent whose fee account is below its floor", async () => {
    const check = (await run(harness({ balances: { "0.0.101": 4n * HBAR } }))).checks.balances!;
    expect(check.ok).toBe(false); expect(check.detail).toContain("gpt fee account");
  });
});
