import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NameServicePort, MirrorPort } from "@three-keys/application";
import type { PolicyConfig } from "@three-keys/domain";
import { acquireLock, poll, pollLoop, releaseLock, startup, takeOverStaleLock } from "./main.js";
import { FileCursor } from "@three-keys/infrastructure";

const key = (n: string) => `02${n.repeat(64)}`;
const address = (n: string) => `0x${n.repeat(40)}`;
const topics = { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" };
const agentConfig = { agent: "1", proposerPublicKey: key("a") };
const config: PolicyConfig = { treasuryAccountId: "0.0.999", treasuryEvmAddress: `0x${"0".repeat(37)}3e7`, routerEvmAddress: address("b"), swapSelector: "0x7ff36ab5", whbarEvmAddress: address("c"), tokenEvmAddress: { USDC: address("d"), SAUCE: address("e") }, perPitchCapTinybar: 1_000n, dailyCapTinybar: 10_000n, maxSlippageBps: 200, maxQuoteAgeMs: 60_000, maxDeadlineWindowSec: 900, maxGas: 2_000_000n, maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50, maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600 };
const names: NameServicePort = { readCommittee: async () => ({ members: ["1", "2", "3"].map((n) => ({ name: n, label: n, hederaPubkey: key(n), hederaAccount: "0.0.1", vendor: "x", model: "x", agentContext: "x" })), treasuryAccountId: "0.0.999", topics }) };
const mirror: MirrorPort = { getSchedule: async () => null, listOpenTreasurySchedules: async () => [], treasuryOutflowLast24hTinybar: async () => 0n, treasuryBalanceTinybar: async () => 0n, accountIdByEvmAddress: async () => null, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("4"), key("5"), key("6")] }), topicSubmitKey: async () => key("a") };

describe("agent startup", () => {
  it("refuses an ENS committee mismatch before worker startup", async () => expect((await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror, agentPublicKey: key("1"), log: () => {} })).reason).toBe("committee"));
  it("refuses invalid policy config before ENS reads", async () => {
    let reads = 0; const result = await startup({ ...agentConfig, policy: { ...config, maxQuoteAgeMs: 60_001 }, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names: { readCommittee: async () => { reads += 1; return names.readCommittee("x"); } }, mirror, agentPublicKey: key("1"), log: () => {} });
    expect(result.reason).toBe("policy"); expect(reads).toBe(0);
  });
  it("refuses a config whose treasury id differs from its policy", async () => {
    const result = await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.998", topics }, { names, mirror, agentPublicKey: key("1"), log: () => {} });
    expect(result.reason).toBe("config");
  });
  it("refuses a config whose treasury long-zero address differs from its policy", async () => {
    const result = await startup({ ...agentConfig, policy: { ...config, treasuryEvmAddress: address("a") }, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror, agentPublicKey: key("1"), log: () => {} });
    expect(result.reason).toBe("config");
  });
  it("refuses when ENS topics differ from worker config", async () => {
    const result = await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics: { ...topics, verdicts: "0.0.9" } }, { names, mirror, agentPublicKey: key("1"), log: () => {} });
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
    expect(await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror: matching, agentPublicKey: key("1"), log: () => {} })).toEqual({ ok: true });
  });
  it("refuses a proposals topic whose submit key differs from the configured proposer key", async () => {
    const matching: MirrorPort = { ...mirror, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("1"), key("2"), key("3")] }), topicSubmitKey: async () => key("b") };
    expect((await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror: matching, agentPublicKey: key("1"), log: () => {} })).reason).toBe("topics");
  });
  it("refuses a proposals topic without a submit key", async () => {
    const matching: MirrorPort = { ...mirror, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("1"), key("2"), key("3")] }), topicSubmitKey: async () => null };
    expect((await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror: matching, agentPublicKey: key("1"), log: () => {} })).reason).toBe("topics");
  });
  it("refuses an own key that is not the configured agent's ENS member", async () => {
    const matching: MirrorPort = { ...mirror, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("1"), key("2"), key("3")] }) };
    expect((await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror: matching, agentPublicKey: key("9"), log: () => {} })).reason).toBe("committee");
  });
  it("refuses an own key assigned to another ENS member", async () => {
    const matching: MirrorPort = { ...mirror, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("1"), key("2"), key("3")] }) };
    expect((await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror: matching, agentPublicKey: key("2"), log: () => {} })).reason).toBe("committee");
  });
  it("refuses when the ENS treasury record names another account even if the keys match", async () => {
    const matching: MirrorPort = { ...mirror, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("1"), key("2"), key("3")] }) };
    const otherTreasury: NameServicePort = { readCommittee: async () => ({ ...(await names.readCommittee("x")), treasuryAccountId: "0.0.998" }) };
    expect((await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names: otherTreasury, mirror: matching, agentPublicKey: key("1"), log: () => {} })).reason).toBe("committee");
  });
  it("refuses a worker treasury id that differs from the policy even when its long-zero address is consistent", async () => {
    const policy = { ...config, treasuryAccountId: "0.0.999", treasuryEvmAddress: `0x${"0".repeat(37)}3e6` }; // long-zero of 0.0.998
    expect((await startup({ ...agentConfig, policy, parentEnsName: "threekeys.eth", treasuryId: "0.0.998", topics }, { names, mirror, agentPublicKey: key("1"), log: () => {} })).reason).toBe("config");
  });
  it("runs polling iterations single-flight", async () => {
    let runs = 0; let active = 0; let maxActive = 0;
    await pollLoop(async () => { runs += 1; active += 1; maxActive = Math.max(maxActive, active); await new Promise((resolve) => setTimeout(resolve, 5)); active -= 1; }, async () => {}, () => runs < 2);
    expect(runs).toBe(2); expect(maxActive).toBe(1);
  });
});

const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");
const envelope = (sequence: number, pitchId: string) => ({ sequence_number: sequence, message: encoded({ v: 1, pitchId, scheduleId: `0.0.${sequence}`, bodyHash: "a".repeat(64), requestSeq: sequence + 100 }) });
const requestMessage = (pitchId: string, thesis: string) => ({ message: encoded({ pitchId, action: { kind: "swap", to: "USDC", amountTinybar: "1" }, thesis }), payer_account_id: "0.0.777" });

describe("proposal intake polling", () => {
  it("resumes after a deliberate failure and uses the visitor request pitch", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-poll-")); const cursor = new FileCursor(join(dir, "cursor.json"));
    let retry = false; let fail = true; const received: unknown[] = [];
    const request = async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/topics/0.0.2/messages") && url.searchParams.get("page") === "2") return new Response(JSON.stringify({ messages: [envelope(2, "pitch-0002")], links: { next: null } }));
      if (url.pathname.endsWith("/topics/0.0.2/messages")) return new Response(JSON.stringify(retry ? { messages: [envelope(2, "pitch-0002")], links: { next: null } } : { messages: [envelope(1, "pitch-0001")], links: { next: "/api/v1/topics/0.0.2/messages?page=2" } }));
      if (url.pathname.endsWith("/messages/101")) return new Response(JSON.stringify(requestMessage("pitch-0001", "visitor thesis one")));
      if (url.pathname.endsWith("/messages/102")) return new Response(JSON.stringify(requestMessage("pitch-0002", "visitor thesis two")));
      throw new Error(`unexpected ${url}`);
    };
    const deliberate = { run: async (input: unknown) => { received.push(input); if (fail && (input as { scheduleId: string }).scheduleId === "0.0.2") { fail = false; throw new Error("deliberation failed"); } } };
    await expect(poll({ mirrorUrl: "https://mirror.example", topics }, deliberate, cursor, request as typeof fetch)).rejects.toThrow("deliberation failed");
    expect(await cursor.get()).toBe(1);
    retry = true;
    await poll({ mirrorUrl: "https://mirror.example", topics }, deliberate, cursor, request as typeof fetch);
    expect(await cursor.get()).toBe(2);
    expect(received[0]).toMatchObject({ pitch: { thesis: "visitor thesis one" }, visitorAccountId: "0.0.777" });
  });

  it.each([
    ["descending", [{ ...envelope(2, "pitch-0002") }, { ...envelope(1, "pitch-0001") }]],
    ["duplicate", [{ ...envelope(1, "pitch-0001") }, { ...envelope(1, "pitch-0001") }]],
  ])("rejects %s sequence numbers without advancing the cursor", async (_name, messages) => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-poll-")); const cursor = new FileCursor(join(dir, "cursor.json"));
    const request = async () => new Response(JSON.stringify({ messages, links: { next: null } }));
    await expect(poll({ mirrorUrl: "https://mirror.example", topics }, { run: async () => {} }, cursor, request as typeof fetch)).rejects.toThrow("sequence numbers are invalid");
    expect(await cursor.get()).toBe(0);
  });

  it("rejects malformed proposal lists and request timeouts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-poll-")); const cursor = new FileCursor(join(dir, "cursor.json"));
    await expect(poll({ mirrorUrl: "https://mirror.example", topics }, { run: async () => {} }, cursor, (async () => new Response(JSON.stringify({ messages: {} }))) as typeof fetch)).rejects.toThrow("messages is not an array");
    const hanging = async (input: string | URL | Request, init?: RequestInit) => new URL(String(input)).pathname.endsWith("/messages") ? new Response(JSON.stringify({ messages: [envelope(1, "pitch-0001")], links: { next: null } })) : await new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }));
    await expect(poll({ mirrorUrl: "https://mirror.example", topics }, { run: async () => {} }, cursor, hanging as typeof fetch, () => {}, 1)).rejects.toThrow();
  });

  it.each([
    ["missing", () => new Response(JSON.stringify({}), { status: 404 })],
    ["chunked", () => new Response(JSON.stringify({ ...requestMessage("pitch-0001", "thesis"), chunk_info: { total: 2 } }))],
    ["mismatched", () => new Response(JSON.stringify(requestMessage("pitch-0002", "thesis")))],
    ["unparsable", () => new Response(JSON.stringify({ message: "not-json", payer_account_id: "0.0.777" }))],
  ])("skips a %s request without calling the LLM path", async (_name, requestResponse) => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-poll-")); const cursor = new FileCursor(join(dir, "cursor.json")); let calls = 0;
    const request = async (input: string | URL | Request) => new URL(String(input)).pathname.endsWith("/messages") ? new Response(JSON.stringify({ messages: [envelope(1, "pitch-0001")], links: { next: null } })) : requestResponse();
    await poll({ mirrorUrl: "https://mirror.example", topics }, { run: async () => { calls += 1; } }, cursor, request as typeof fetch);
    expect(calls).toBe(0); expect(await cursor.get()).toBe(1);
  });
});
