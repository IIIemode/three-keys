import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NameServicePort, MirrorPort } from "@three-keys/application";
import type { PolicyConfig } from "@three-keys/domain";
import { acquireLock, pollLoop, releaseLock, startup, takeOverStaleLock } from "./main.js";

const key = (n: string) => `02${n.repeat(64)}`;
const address = (n: string) => `0x${n.repeat(40)}`;
const topics = { proposals: "0.0.2", verdicts: "0.0.3" };
const config: PolicyConfig = { treasuryAccountId: "0.0.999", treasuryEvmAddress: `0x${"0".repeat(37)}3e7`, routerEvmAddress: address("b"), swapSelector: "0x7ff36ab5", whbarEvmAddress: address("c"), tokenEvmAddress: { USDC: address("d"), SAUCE: address("e") }, perPitchCapTinybar: 1_000n, dailyCapTinybar: 10_000n, maxSlippageBps: 200, maxQuoteAgeMs: 60_000, maxDeadlineWindowSec: 900, maxGas: 2_000_000n, maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50, maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600 };
const names: NameServicePort = { readCommittee: async () => ({ members: ["1", "2", "3"].map((n) => ({ name: n, label: n, hederaPubkey: key(n), hederaAccount: "0.0.1", vendor: "x", model: "x", agentContext: "x" })), treasuryAccountId: "0.0.999", topics: { requests: "0.0.1", ...topics } }) };
const mirror: MirrorPort = { getSchedule: async () => null, listOpenTreasurySchedules: async () => [], treasuryOutflowLast24hTinybar: async () => 0n, treasuryBalanceTinybar: async () => 0n, accountIdByEvmAddress: async () => null, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("4"), key("5"), key("6")] }) };

describe("agent startup", () => {
  it("refuses an ENS committee mismatch before worker startup", async () => expect((await startup({ policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror, log: () => {} })).reason).toBe("committee"));
  it("refuses invalid policy config before ENS reads", async () => {
    let reads = 0; const result = await startup({ policy: { ...config, maxQuoteAgeMs: 60_001 }, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names: { readCommittee: async () => { reads += 1; return names.readCommittee("x"); } }, mirror, log: () => {} });
    expect(result.reason).toBe("policy"); expect(reads).toBe(0);
  });
  it("refuses a config whose treasury id differs from its policy", async () => {
    const result = await startup({ policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.998", topics }, { names, mirror, log: () => {} });
    expect(result.reason).toBe("config");
  });
  it("refuses a config whose treasury long-zero address differs from its policy", async () => {
    const result = await startup({ policy: { ...config, treasuryEvmAddress: address("a") }, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror, log: () => {} });
    expect(result.reason).toBe("config");
  });
  it("refuses when ENS topics differ from worker config", async () => {
    const result = await startup({ policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics: { ...topics, verdicts: "0.0.9" } }, { names, mirror, log: () => {} });
    expect(result.reason).toBe("topics");
  });
  it("refuses a live worker lock and takes over a dead one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-lock-")); const lock = join(dir, "worker.lock");
    await writeFile(lock, "123\n");
    await expect(acquireLock(dir, () => {}, { pid: 456, kill: () => {} })).rejects.toThrow("agent worker lock already exists");
    const logs: string[] = []; const path = await acquireLock(dir, (line) => logs.push(line), { pid: 456, kill: () => { const error = Object.assign(new Error("dead"), { code: "ESRCH" }); throw error; } });
    expect(await readFile(path, "utf8")).toBe("456\n"); expect(logs).toEqual([expect.stringContaining("taking over")]);
    await releaseLock(path);
  });
  it("refuses a takeover when the lock was replaced by a live worker after the stale read, and restores that lock", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-lock-")); const lock = join(dir, "worker.lock");
    await writeFile(lock, "1001\n"); // worker A replaced the stale "999" lock after we read it
    await expect(takeOverStaleLock(lock, "999")).rejects.toThrow("agent worker lock already exists");
    expect(await readFile(lock, "utf8")).toBe("1001\n");
  });
  it("refuses a takeover when the stale lock already vanished (another worker took it over)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-lock-"));
    await expect(takeOverStaleLock(join(dir, "worker.lock"), "999")).rejects.toThrow("agent worker lock already exists");
  });
  it("starts when ENS, config and the treasury key all agree", async () => {
    const matching: MirrorPort = { ...mirror, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("1"), key("2"), key("3")] }) };
    expect(await startup({ policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror: matching, log: () => {} })).toEqual({ ok: true });
  });
  it("refuses when the ENS treasury record names another account even if the keys match", async () => {
    const matching: MirrorPort = { ...mirror, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("1"), key("2"), key("3")] }) };
    const otherTreasury: NameServicePort = { readCommittee: async () => ({ ...(await names.readCommittee("x")), treasuryAccountId: "0.0.998" }) };
    expect((await startup({ policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names: otherTreasury, mirror: matching, log: () => {} })).reason).toBe("committee");
  });
  it("refuses a worker treasury id that differs from the policy even when its long-zero address is consistent", async () => {
    const policy = { ...config, treasuryAccountId: "0.0.999", treasuryEvmAddress: `0x${"0".repeat(37)}3e6` }; // long-zero of 0.0.998
    expect((await startup({ policy, parentEnsName: "threekeys.eth", treasuryId: "0.0.998", topics }, { names, mirror, log: () => {} })).reason).toBe("config");
  });
  it("runs polling iterations single-flight", async () => {
    let runs = 0; let active = 0; let maxActive = 0;
    await pollLoop(async () => { runs += 1; active += 1; maxActive = Math.max(maxActive, active); await new Promise((resolve) => setTimeout(resolve, 5)); active -= 1; }, async () => {}, () => runs < 2);
    expect(runs).toBe(2); expect(maxActive).toBe(1);
  });
});
