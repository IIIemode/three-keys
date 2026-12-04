import { chmod, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NameServicePort, MirrorPort } from "@three-keys/application";
import { bodyHash, type PolicyConfig } from "@three-keys/domain";
import { acquireLock, composeAgent, createEnsWriter, keyFileIsSafe, parseConfig, poll, pollLoop, releaseLock, startup, takeOverStaleLock, type AgentConfig } from "./main.js";
import { FileCursor } from "@three-keys/infrastructure";

const key = (n: string) => `02${n.repeat(64)}`;
const address = (n: string) => `0x${n.repeat(40)}`;
const topics = { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3", heartbeats: "0.0.4" };
const agentConfig = { agent: "1", proposerPublicKey: key("a") };
const config: PolicyConfig = { treasuryAccountId: "0.0.999", treasuryEvmAddress: `0x${"0".repeat(37)}3e7`, routerEvmAddress: address("b"), swapSelector: "0x7ff36ab5", whbarEvmAddress: address("c"), tokenEvmAddress: { USDC: address("d"), SAUCE: address("e") }, perPitchCapTinybar: 1_000n, dailyCapTinybar: 10_000n, maxSlippageBps: 200, maxQuoteAgeMs: 60_000, maxDeadlineWindowSec: 900, maxGas: 2_000_000n, maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50, maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600 };
const names: NameServicePort = { readCommittee: async () => ({ members: ["1", "2", "3"].map((n) => ({ name: n, label: n, hederaPubkey: key(n), hederaAccount: "0.0.1", vendor: "x", model: "x", agentContext: "x" })), treasuryAccountId: "0.0.999", topics }) };
const mirror: MirrorPort = { getSchedule: async () => null, listOpenTreasurySchedules: async () => [], treasuryOutflowLast24hTinybar: async () => 0n, treasuryBalanceTinybar: async () => 0n, accountBalanceTinybar: async () => 0n, accountIdByEvmAddress: async () => null, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("4"), key("5"), key("6")] }), topicSubmitKey: async () => key("a"), topicMessagesAfter: async () => [], topicMessagesPage: async () => [], latestTopicMessages: async () => [], topicHeadSequence: async () => 0, topicMessage: async () => null, payerWasCreatedBy: async () => true, transactionById: async () => { throw new Error("not used"); }, scheduledInnerResult: async () => { throw new Error("not used"); }, latestTransactionTimestamp: async () => { throw new Error("not used"); }, simulateContractCall: async () => { throw new Error("not used"); } };

describe("agent startup", () => {
  it("accepts a 0600 regular key file owned by the current worker", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-key-")); const path = join(dir, "agent.key");
    await writeFile(path, "key"); await chmod(path, 0o600);
    expect(await keyFileIsSafe(path)).toBe(true);
  });
  it("refuses a world-readable key file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-key-")); const path = join(dir, "agent.key");
    await writeFile(path, "key"); await chmod(path, 0o644);
    expect(await keyFileIsSafe(path)).toBe(false);
  });
  it("refuses a symlink even when its target has safe permissions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-key-")); const target = join(dir, "target.key"); const path = join(dir, "agent.key");
    await writeFile(target, "key"); await chmod(target, 0o600); await symlink(target, path);
    expect(await keyFileIsSafe(path)).toBe(false);
  });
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
  it("refuses a requests topic that differs from worker config", async () => {
    const result = await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics: { ...topics, requests: "0.0.9" } }, { names, mirror, agentPublicKey: key("1"), log: () => {} });
    expect(result.reason).toBe("topics");
  });
  it("refuses a heartbeats topic that differs from ENS hcs-heartbeats", async () => {
    const result = await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics: { ...topics, heartbeats: "0.0.9" } }, { names, mirror, agentPublicKey: key("1"), log: () => {} });
    expect(result.reason).toBe("topics");
  });
  it("refuses to start when ENS has no hcs-heartbeats record", async () => {
    const noRecord: NameServicePort = { readCommittee: async () => { const committee = await names.readCommittee("x"); const { heartbeats: _heartbeats, ...rest } = committee.topics; return { ...committee, topics: rest }; } };
    const result = await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names: noRecord, mirror, agentPublicKey: key("1"), log: () => {} });
    expect(result.reason).toBe("topics");
  });
  it("refuses an empty own ENS agent context", async () => {
    const empty: NameServicePort = { readCommittee: async () => ({ ...(await names.readCommittee("x")), members: (await names.readCommittee("x")).members.map((member) => member.label === "1" ? { ...member, agentContext: "" } : member) }) };
    expect((await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names: empty, mirror, agentPublicKey: key("1"), log: () => {} })).reason).toBe("context");
  });
  it("refuses when the configured LLM model differs from its ENS record", async () => {
    const matching: MirrorPort = { ...mirror, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("1"), key("2"), key("3")] }) };
    expect((await startup({ ...agentConfig, llm: { model: "other" }, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror: matching, agentPublicKey: key("1"), log: () => {} })).reason).toBe("config");
  });
  it.each([
    ["unknown llm field", (value: any) => { value.llm.authHeaderValue = "value"; }, "authHeaderValue"],
    ["bad authEnv", (value: any) => { value.llm.authEnv = "bad-name"; }, "authEnv"],
    ["bad authScheme", (value: any) => { value.llm.authScheme = "Basic"; }, "authScheme"],
    ["bad maxTokensParam", (value: any) => { value.llm.maxTokensParam = "tokens"; }, "maxTokensParam"],
    ["unknown ens field", (value: any) => { value.ens.extra = 1; }, "extra"],
    ["string ENS write cap", (value: any) => { value.ens.maxWritesPerDay = "150k"; }, "maxWritesPerDay"],
    ["non-integer ENS write cap", (value: any) => { value.ens.maxWritesPerDay = 1.5; }, "maxWritesPerDay"],
    ["negative ENS write cap", (value: any) => { value.ens.maxWritesPerDay = -1; }, "maxWritesPerDay"],
    ["missing heartbeats topic", (value: any) => { delete value.topics.heartbeats; }, "invalid topics.heartbeats"],
    ["malformed heartbeats topic", (value: any) => { value.topics.heartbeats = "topic-1"; }, "invalid topics.heartbeats"],
    ["heartbeat interval above 3600 s", (value: any) => { value.heartbeatIntervalSec = 3601; }, "invalid heartbeatIntervalSec"],
    ["heartbeat interval below 60 s", (value: any) => { value.heartbeatIntervalSec = 30; }, "invalid heartbeatIntervalSec"],
  ])("parseConfig refuses %s", (_name, mutate, message) => {
    const value = { agent: "claude", dataDir: "/tmp", keyPath: "/tmp/key", sepoliaKeyPath: "/tmp/sepolia", feeAccountId: "0.0.1", treasuryId: "0.0.999", proposerAccountId: "0.0.2", proposerPublicKey: key("a"), parentEnsName: "threekeys.eth", topics: { ...topics }, mirrorUrl: "http://unused", ensRpcUrl: "http://unused", ethereumPrimaryRpc: "http://unused", ethereumBackupRpc: "http://unused", llm: { baseUrl: "http://unused", authEnv: "TEST_LLM_KEY", authScheme: "Bearer", model: "x", maxTokens: 8000, maxTokensParam: "max_tokens", timeoutMs: 1, llmDailyCapTotal: 1, llmDailyCapPerVisitor: 1 }, ens: {}, policy: { ...config } };
    mutate(value);
    expect(() => parseConfig(JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item))).toThrow(message);
  });
  it("labels an RPC failure when resolving ENS at startup fails", async () => {
    const logs: string[] = []; let resolves = 0;
    const result = await createEnsWriter({ agent: "claude", parentEnsName: "threekeys.eth", ensRpcUrl: "http://unused" }, "key", (line) => logs.push(line), () => ({ write: async () => {}, resolve: async () => { resolves += 1; throw new Error("offline"); } }));
    expect(result).toBeNull(); expect(resolves).toBe(1); expect(logs).toEqual(["ENS last-verdict disabled: rpc"]);
  });
  it("labels a malformed ENS key without logging its text", async () => {
    const malformed = "not-a-sepolia-key"; const logs: string[] = [];
    expect(await createEnsWriter({ agent: "claude", parentEnsName: "threekeys.eth", ensRpcUrl: "http://unused" }, malformed, (line) => logs.push(line))).toBeNull();
    expect(logs).toEqual(["ENS last-verdict disabled: key malformed"]); expect(logs.join(" ")).not.toContain(malformed);
  });
  it("returns the resolved ENS writer without resolving it again", async () => {
    let resolves = 0; const writer = { write: async () => {}, resolve: async () => { resolves += 1; } };
    expect(await createEnsWriter({ agent: "claude", parentEnsName: "threekeys.eth", ensRpcUrl: "http://unused" }, "key", () => {}, () => writer)).toBe(writer);
    expect(resolves).toBe(1);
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
    expect(await startup({ ...agentConfig, policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999", topics }, { names, mirror: matching, agentPublicKey: key("1"), log: () => {} })).toMatchObject({ ok: true, persona: "x" });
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
  it("passes the ENS agent-context and the signed verdict history from the verdicts topic through composition to the LLM", async () => {
    const matching: MirrorPort = { ...mirror, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("1"), key("2"), key("3")] }) };
    const ensPersona = "ens persona text";
    const ensNames: NameServicePort = { readCommittee: async () => ({ ...(await names.readCommittee("x")), members: (await names.readCommittee("x")).members.map((member) => member.label === "1" ? { ...member, agentContext: ensPersona } : member) }) };
    const workerConfig: AgentConfig = { ...agentConfig, dataDir: "/tmp", keyPath: "/tmp/key", sepoliaKeyPath: "/tmp/sepolia.key", feeAccountId: "0.0.10", treasuryId: "0.0.999", proposerAccountId: "0.0.1", parentEnsName: "threekeys.eth", topics, mirrorUrl: "http://unused", ensRpcUrl: "http://unused", ethereumPrimaryRpc: "http://unused", ethereumBackupRpc: "http://unused", llm: { baseUrl: "http://unused", authEnv: "TEST_LLM_KEY", authScheme: "Bearer", model: "x", maxTokens: 8000, maxTokensParam: "max_tokens", timeoutMs: 1, llmDailyCapTotal: 1, llmDailyCapPerVisitor: 1 }, ens: {}, policy: config };
    const gate = await startup(workerConfig, { names: ensNames, mirror: matching, agentPublicKey: key("1"), log: () => {} });
    if (!gate.ok) throw new Error(`unexpected startup refusal: ${gate.reason}`);
    const body = { scheduleId: "0.0.123", payerAccountId: config.treasuryAccountId, contractEvmAddress: config.routerEvmAddress, functionSelector: config.swapSelector, path: [config.whbarEvmAddress, config.tokenEvmAddress.USDC], recipientEvmAddress: config.treasuryEvmAddress, payableTinybar: 100n, maxTransactionFeeTinybar: 100_000_000n, amountOutMin: 980n, deadlineSec: 1700n, gas: 1_000_000n, scheduleMemo: "pitch-1234", expirationSec: 1050n, waitForExpiry: false, strictDecode: true };
    let records: { pitchId: string; scheduleId: string; status: "inflight" | "final"; vote: "yes" | "no" | null; published: boolean }[] = []; let system = ""; let user = "";
    const peerVerdict = { v: 1, agent: "2", pitchId: "pitch-old", scheduleId: "0.0.55", bodyHash: "h", vote: "no", reasons: ["PEG"], atMs: 0 };
    const composedMirror: MirrorPort = { ...matching, latestTopicMessages: async (topic) => topic === topics.verdicts ? [{ sequenceNumber: 1, consensusTimestamp: "1.0", payerAccountId: "0.0.5", chunkTotal: 1, messageBase64: Buffer.from(JSON.stringify({ payload: peerVerdict, sig: "a".repeat(128) })).toString("base64") }] : [], getSchedule: async () => ({ scheduleId: body.scheduleId, payerAccountId: body.payerAccountId, creatorAccountId: "0.0.1", memo: body.scheduleMemo, expirationSec: body.expirationSec, waitForExpiry: false, executedTimestamp: null, deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "unused" }) };
    const { deliberate } = composeAgent(workerConfig, gate, {
      mirror: () => composedMirror, decoder: () => ({ decode: () => ({ body }) }), dex: () => ({ quoteHbarToToken: async () => ({ amountInTinybar: 100n, to: "USDC", amountOut: 1_000n, fetchedAtMs: 999_500 }) }),
      market: () => ({ readPeg: async () => ({ spotAmountIn: 1_000_000n, spotAmountOut: 1_000_000n, decimalsIn: 6, decimalsOut: 6, twapTick: 0, twapToken0IsUsdc: true, fetchedAtMs: 999_500 }), readStress: async () => ({ ethUsd30mPct: 0, btcEth30mPct: 0, fetchedAtMs: 1_000_000 }) }),
      decisions: () => ({ list: async () => records, markInflight: async (pitchId, scheduleId) => { records.push({ pitchId, scheduleId, status: "inflight", vote: null, published: false }); }, markFinal: async (pitchId, scheduleId, vote) => { records = records.map((record) => record.pitchId === pitchId && record.scheduleId === scheduleId ? { ...record, status: "final", vote, published: false } : record); }, markPublishAttempt: async () => {}, markPublished: async (pitchId, scheduleId) => { records = records.map((record) => record.pitchId === pitchId && record.scheduleId === scheduleId ? { ...record, published: true } : record); }, markAbandoned: async () => {} }),
      outstanding: () => ({ reserve: async () => {}, ownOutstandingSignedTinybar: async () => 0n }), llm: () => ({ complete: async (input) => { system = input.system; user = input.user; return '{"vote":"yes","confidence":0.9,"reasons":["within policy"]}'; } }), verdicts: () => ({ publish: async () => {} }), signer: () => ({ scheduleSign: async () => ({ status: "SUCCESS" }) }), verifier: () => ({ verify: () => true }), cursor: () => ({ get: async () => 0, set: async () => {} }), clock: () => ({ nowMs: () => 1_000_000 }),
    });
    await deliberate.run({ pitch: { pitchId: "pitch-1234", action: { kind: "swap", to: "USDC", amountTinybar: 100n }, thesis: "thesis" }, scheduleId: body.scheduleId, envelopeBodyHash: bodyHash(body), visitorAccountId: "0.0.777" });
    expect(system).toBe(ensPersona);
    expect(user).toContain('[{"agent":"2","vote":"no","reasons":["PEG"],"at":"1970-01-01T00:00:00.000Z"}]');
  });
  it("runs polling iterations single-flight", async () => {
    let runs = 0; let active = 0; let maxActive = 0;
    await pollLoop(async () => { runs += 1; active += 1; maxActive = Math.max(maxActive, active); await new Promise((resolve) => setTimeout(resolve, 5)); active -= 1; }, async () => {}, () => runs < 2, () => {}, null);
    expect(runs).toBe(2); expect(maxActive).toBe(1);
  });
  it("logs a failed poll tick and keeps polling instead of ending the worker", async () => {
    let runs = 0; const lines: string[] = [];
    await pollLoop(async () => { runs += 1; if (runs === 1) throw new Error("mirror HTTP 429"); }, async () => {}, () => runs < 2, (line) => lines.push(line), null);
    expect(runs).toBe(2); expect(lines).toEqual(["proposal poll failed: mirror HTTP 429"]);
  });
  it("beats only after a successful tick, at the configured interval", async () => {
    let runs = 0; let beats = 0; let now = 1;
    await pollLoop(async () => { runs += 1; if (runs === 1) throw new Error("mirror"); }, async () => { await Promise.resolve(); now += 60_000; }, () => runs < 6, () => {}, { beat: async () => { beats += 1; } }, { nowMs: () => now }, 120);
    expect(beats).toBe(3);
  });
  it("retries a failed heartbeat only after the interval, not on every tick", async () => {
    let runs = 0; let beats = 0; let now = 0;
    await pollLoop(async () => { runs += 1; }, async () => { await Promise.resolve(); await Promise.resolve(); now += 2_000; }, () => runs < 30, () => {}, { beat: async () => { beats += 1; throw new Error("INSUFFICIENT_PAYER_BALANCE"); } }, { nowMs: () => now }, 240);
    expect(beats).toBe(1);
  });
  it("does not overlap heartbeats and logs a heartbeat failure without stopping polling", async () => {
    let runs = 0; let beats = 0; let resolveFirst: (() => void) | undefined; const logs: string[] = [];
    await pollLoop(async () => { runs += 1; }, async () => { if (runs === 2) resolveFirst?.(); await Promise.resolve(); await Promise.resolve(); }, () => runs < 4, (line) => logs.push(line), { beat: async () => { beats += 1; if (beats === 1) await new Promise<void>((resolve) => { resolveFirst = resolve; }); else throw new Error("topic unavailable"); } }, { nowMs: () => runs * 300_000 }, 60);
    await Promise.resolve(); await Promise.resolve();
    expect(beats).toBe(3); expect(logs).toEqual(["heartbeat failed: topic unavailable", "heartbeat failed: topic unavailable"]);
  });
});

const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");
const proposalMessage = (sequence: number, pitchId: string) => ({ sequenceNumber: sequence, consensusTimestamp: `${sequence}.1`, payerAccountId: "0.0.8", messageBase64: encoded({ v: 1, pitchId, scheduleId: `0.0.${sequence}`, bodyHash: "a".repeat(64), requestSeq: sequence + 100 }), chunkTotal: 1 });
const requestMessage = (sequence: number, pitchId: string, thesis: string, chunkTotal = 1) => ({ sequenceNumber: sequence, consensusTimestamp: `${sequence}.1`, payerAccountId: "0.0.777", messageBase64: encoded({ pitchId, action: { kind: "swap", to: "USDC", amountTinybar: "1" }, thesis }), chunkTotal });
const worker = (run: (input: unknown) => Promise<void>, rejectRequest: (pitchId: string, scheduleId: string, envelopeBodyHash: string) => Promise<void> = async () => {}) => ({ run, rejectRequest });

describe("proposal intake polling", () => {
  it("resumes after a deliberate failure and uses the visitor request pitch", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-poll-")); const cursor = new FileCursor(join(dir, "cursor.json"));
    let retry = false; let fail = true; const received: unknown[] = [];
    const intake = { topicMessagesAfter: async () => retry ? [proposalMessage(2, "pitch-0002")] : [proposalMessage(1, "pitch-0001"), proposalMessage(2, "pitch-0002")], topicMessage: async (_topic: string, sequence: number) => sequence === 101 ? requestMessage(sequence, "pitch-0001", "visitor thesis one") : requestMessage(sequence, "pitch-0002", "visitor thesis two") };
    const deliberate = worker(async (input) => { received.push(input); if (fail && (input as { scheduleId: string }).scheduleId === "0.0.2") { fail = false; throw new Error("deliberation failed"); } });
    await expect(poll({ topics }, intake, deliberate, cursor)).rejects.toThrow("deliberation failed");
    expect(await cursor.get()).toBe(1);
    retry = true;
    await poll({ topics }, intake, deliberate, cursor);
    expect(await cursor.get()).toBe(2);
    expect(received[0]).toMatchObject({ pitch: { thesis: "visitor thesis one" }, visitorAccountId: "0.0.777" });
  });

  it.each([["descending", [proposalMessage(2, "pitch-0002"), proposalMessage(1, "pitch-0001")] ], ["duplicate", [proposalMessage(1, "pitch-0001"), proposalMessage(1, "pitch-0001")]]])("rejects %s sequence numbers without advancing the cursor", async (_name, messages) => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-poll-")); const cursor = new FileCursor(join(dir, "cursor.json"));
    const intake = { topicMessagesAfter: async () => messages, topicMessage: async () => null };
    await expect(poll({ topics }, intake, worker(async () => {}), cursor)).rejects.toThrow("sequence numbers are invalid");
    expect(await cursor.get()).toBe(0);
  });

  it("throws on a request 503 without advancing the cursor", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-poll-")); const cursor = new FileCursor(join(dir, "cursor.json"));
    const intake = { topicMessagesAfter: async () => [proposalMessage(1, "pitch-0001")], topicMessage: async () => { throw new Error("mirror 503"); } };
    await expect(poll({ topics }, intake, worker(async () => {}), cursor)).rejects.toThrow("mirror 503");
    expect(await cursor.get()).toBe(0);
  });

  it.each([["missing", async () => null], ["chunked", async () => requestMessage(101, "pitch-0001", "thesis", 2)], ["mismatched", async () => requestMessage(101, "pitch-0002", "thesis")], ["unparsable", async () => ({ ...requestMessage(101, "pitch-0001", "thesis"), messageBase64: "not-json" })]])("publishes REQUEST no and finalizes a %s request", async (_name, topicMessage) => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-poll-")); const cursor = new FileCursor(join(dir, "cursor.json")); let runs = 0; const rejects: unknown[] = [];
    const intake = { topicMessagesAfter: async () => [proposalMessage(1, "pitch-0001")], topicMessage };
    await poll({ topics }, intake, worker(async () => { runs += 1; }, async (pitchId, scheduleId, envelopeBodyHash) => { rejects.push({ pitchId, scheduleId, envelopeBodyHash }); }), cursor);
    expect(runs).toBe(0); expect(rejects).toEqual([{ pitchId: "pitch-0001", scheduleId: "0.0.1", envelopeBodyHash: "a".repeat(64) }]); expect(await cursor.get()).toBe(1);
  });

  it("logs the reason when an invalid envelope is skipped", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-poll-")); const cursor = new FileCursor(join(dir, "cursor.json")); const logs: string[] = [];
    const intake = { topicMessagesAfter: async () => [{ ...proposalMessage(1, "pitch-0001"), messageBase64: "not-json" }], topicMessage: async () => null };
    await poll({ topics }, intake, worker(async () => {}), cursor, (line) => logs.push(line));
    expect(logs).toEqual(["skipped proposal sequence 1: invalid envelope"]);
  });
});
