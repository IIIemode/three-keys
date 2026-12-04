import { describe, expect, it } from "vitest";
import type { MirrorPort, NameServicePort } from "@three-keys/application";
import type { PolicyConfig } from "@three-keys/domain";
import type { ProposerJournal } from "@three-keys/application";
import { initializeJournal, startup, tickLoop } from "./main.js";

const key = (digit: string) => `02${digit.repeat(64)}`;
const address = (number: bigint) => `0x${number.toString(16).padStart(40, "0")}`;
const topics = { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" };
const policy: PolicyConfig = { treasuryAccountId: "0.0.7", treasuryEvmAddress: address(7n), routerEvmAddress: `0x${"a".repeat(40)}`, swapSelector: "0x7ff36ab5", whbarEvmAddress: `0x${"b".repeat(40)}`, tokenEvmAddress: { USDC: `0x${"c".repeat(40)}`, SAUCE: `0x${"d".repeat(40)}` }, perPitchCapTinybar: 1_000n, dailyCapTinybar: 10_000n, maxSlippageBps: 200, maxQuoteAgeMs: 60_000, maxDeadlineWindowSec: 900, maxGas: 300_000n, maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50, maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600 };
const config = { treasuryId: "0.0.7", proposerAccountId: "0.0.8", parentEnsName: "threekeys.eth", topics, policy, minPitchTinybar: 1n, dailyCapTinybar: 10_000n, maxSchedulesPerDay: 3, maxProposalsPerPayerPerDay: 3, extraAllowedPayers: [], visitorSponsorAccountIds: [], maxSchedulesPerHour: 8, llmDailyCapPerVisitor: 3, llmDailyCapTotal: 3, proposerSlippageBps: 100, gas: 300_000n, innerMaxFeeTinybar: 100_000_000n, scheduleLifetimeSec: 540, maxRequestAgeSec: 1_800 };
function names(): NameServicePort { return { readCommittee: async () => ({ members: ["1", "2", "3"].map((label) => ({ name: label, label, hederaPubkey: key(label), hederaAccount: "0.0.1", vendor: "x", model: "x", agentContext: "x" })), treasuryAccountId: "0.0.7", topics }) }; }
function mirror(): MirrorPort { return { getSchedule: async () => null, listOpenTreasurySchedules: async () => [], treasuryOutflowLast24hTinybar: async () => 0n, treasuryBalanceTinybar: async () => 0n, accountBalanceTinybar: async () => 0n, accountIdByEvmAddress: async () => null, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("1"), key("2"), key("3")] }), topicSubmitKey: async () => key("a"), topicMessagesAfter: async () => [], topicMessagesPage: async () => [], latestTopicMessages: async () => [], topicHeadSequence: async () => 0, topicMessage: async () => null, payerWasCreatedBy: async () => true, transactionById: async () => { throw new Error("not used"); }, scheduledInnerResult: async () => { throw new Error("not used"); }, latestTransactionTimestamp: async () => { throw new Error("not used"); }, simulateContractCall: async () => { throw new Error("not used"); } }; }

describe("proposer startup", () => {
  // Each case must fail on its own check: a case that fails earlier for another reason would stay green with its check deleted.
  const expectedReason: Record<string, string> = { "policy invalid": "policy", "treasury mismatch": "config", "slippage margin": "parameters", "gas margin": "parameters", "inner fee low margin": "parameters", "inner fee high margin": "parameters", "lifetime plus 30 margin": "parameters", "lifetime plus 90 margin": "parameters", "daily cap margin": "parameters", "payer LLM budget": "parameters", "schedule LLM budget": "parameters", "ENS treasury": "committee", "ENS topics": "topics", "committee treasury key": "committee", "proposals submit key": "topics" };
  it.each([
    ["policy invalid", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, policy: { ...c.policy, maxGas: 0n } })],
    ["treasury mismatch", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, treasuryId: "0.0.8" })],
    ["slippage margin", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, proposerSlippageBps: c.policy.maxSlippageBps })],
    ["gas margin", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, gas: c.policy.maxGas + 1n })],
    ["inner fee low margin", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, innerMaxFeeTinybar: 99_999_999n })],
    ["inner fee high margin", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, innerMaxFeeTinybar: c.policy.maxTxFeeTinybar + 1n })],
    ["lifetime plus 30 margin", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, scheduleLifetimeSec: c.policy.maxScheduleLifetimeSec - 29 })],
    ["lifetime plus 90 margin", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, policy: { ...c.policy, maxScheduleLifetimeSec: 1_000, maxDeadlineWindowSec: 900 }, scheduleLifetimeSec: 811 })],
    ["daily cap margin", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, policy: { ...c.policy, dailyCapTinybar: 9_999n }, dailyCapTinybar: 9_999n })],
    ["payer LLM budget", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, maxProposalsPerPayerPerDay: c.llmDailyCapPerVisitor + 1 })],
    ["schedule LLM budget", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, maxSchedulesPerDay: c.llmDailyCapTotal + 1 })],
    ["ENS treasury", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, parentEnsName: "other.eth" })],
    ["ENS topics", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => ({ ...c, topics: { ...c.topics, requests: "0.0.9" } })],
    ["committee treasury key", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => c],
    ["proposals submit key", (c: typeof config, _n: NameServicePort, _m: MirrorPort) => c],
  ])("refuses %s", async (_name, mutate) => {
    const n = names(); const m = mirror(); const next = mutate(config, n, m);
    if (_name === "ENS treasury") n.readCommittee = async () => ({ ...(await names().readCommittee("x")), treasuryAccountId: "0.0.9" });
    if (_name === "ENS topics") n.readCommittee = async () => ({ ...(await names().readCommittee("x")), topics: { ...topics, requests: "0.0.10" } });
    if (_name === "committee treasury key") m.accountKey = async () => ({ kind: "single", key: key("9") });
    if (_name === "proposals submit key") m.topicSubmitKey = async () => key("b");
    expect(await startup(next, { names: n, mirror: m, proposerPublicKey: key("a"), operatorAccountId: "0.0.8", log: () => {} })).toEqual({ ok: false, reason: expectedReason[_name] });
  });
  it("returns the startup-verified committee for tick-time verdict verification", async () => {
    const result = await startup(config, { names: names(), mirror: mirror(), proposerPublicKey: key("a"), operatorAccountId: "0.0.8", log: () => {} });
    expect(result).toMatchObject({ ok: true, committee: [{ label: "1" }, { label: "2" }, { label: "3" }] });
  });
  it("refuses a proposer account that differs from the operator account", async () => {
    expect(await startup(config, { names: names(), mirror: mirror(), proposerPublicKey: key("a"), operatorAccountId: "0.0.9", log: () => {} })).toMatchObject({ ok: false, reason: "config" });
  });
  it("initializes the journal from the proposal history and the verdict head without scanning old verdicts", async () => {
    let saved: ProposerJournal | null = null; const journal = { load: async () => null, save: async (value: ProposerJournal) => { saved = value; } };
    const m = mirror(); const calls: string[] = [];
    m.topicMessagesAfter = async (topic) => { calls.push(topic); return topic === topics.proposals ? [{ sequenceNumber: 5, consensusTimestamp: "1.0", payerAccountId: "0.0.1", chunkTotal: 1, messageBase64: Buffer.from(JSON.stringify({ v: 1, pitchId: "pitch-1234", scheduleId: "0.0.11", bodyHash: "a".repeat(64), requestSeq: 4 })).toString("base64") }] : []; };
    m.topicHeadSequence = async () => 99;
    await initializeJournal(journal, m, config); expect(saved).toMatchObject({ requestCursor: 4, verdictCursor: 99 }); expect(calls).toEqual([topics.proposals]);
  });
});

describe("proposer tick loop", () => {
  it("logs a failed tick and keeps ticking instead of ending the proposer", async () => {
    let ticks = 0; const lines: string[] = [];
    await tickLoop(async () => { ticks += 1; if (ticks === 1) throw new Error("mirror HTTP 503"); }, async () => {}, () => ticks < 2, (line) => lines.push(line));
    expect(ticks).toBe(2); expect(lines).toEqual(["proposer tick failed: mirror HTTP 503"]);
  });
});
