import { describe, expect, it } from "vitest";
import { bodyHash, type PolicyConfig, type ScheduledSwapBody } from "@three-keys/domain";
import { Proposer, emptyProposerJournal, type ProposerConfig } from "./proposer.js";
import type { CommitteeMember, MirrorPort, ProposerJournal, TopicMessage } from "./ports.js";

const address = (n: string) => `0x${n.repeat(40)}`;
const policy: PolicyConfig = { treasuryAccountId: "0.0.7", treasuryEvmAddress: `0x${"0".repeat(39)}7`, routerEvmAddress: address("a"), swapSelector: "0x7ff36ab5", whbarEvmAddress: address("b"), tokenEvmAddress: { USDC: address("c"), SAUCE: address("d") }, perPitchCapTinybar: 1_000n, dailyCapTinybar: 10_000n, maxSlippageBps: 200, maxQuoteAgeMs: 60_000, maxDeadlineWindowSec: 900, maxGas: 300_000n, maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50, maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600 };
const config: ProposerConfig = { treasuryId: "0.0.7", proposerAccountId: "0.0.8", parentEnsName: "threekeys.eth", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" }, policy, minPitchTinybar: 1n, dailyCapTinybar: 10_000n, maxSchedulesPerDay: 3, maxProposalsPerPayerPerDay: 3, extraAllowedPayers: [], visitorSponsorAccountIds: [], maxSchedulesPerHour: 8, llmDailyCapPerVisitor: 3, llmDailyCapTotal: 3, proposerSlippageBps: 100, gas: 300_000n, innerMaxFeeTinybar: 100_000_000n, scheduleLifetimeSec: 540, maxRequestAgeSec: 1_800 };
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");
const request = { sequenceNumber: 1, consensusTimestamp: "1000.0", payerAccountId: "0.0.9", messageBase64: encoded({ pitchId: "pitch-1234", action: { kind: "swap", to: "USDC", amountTinybar: "100" }, thesis: "safe" }), chunkTotal: 1 };
const committee: CommitteeMember[] = ["claude", "gpt", "gemini"].map((label) => ({ name: label, label, hederaPubkey: `${label}-key`, hederaAccount: "0.0.1", vendor: "x", model: "x", agentContext: "x" }));
function built(scheduleId = "0.0.11"): ScheduledSwapBody { return { scheduleId, payerAccountId: policy.treasuryAccountId, contractEvmAddress: policy.routerEvmAddress, functionSelector: policy.swapSelector, path: [policy.whbarEvmAddress, policy.tokenEvmAddress.USDC], recipientEvmAddress: policy.treasuryEvmAddress, payableTinybar: 100n, maxTransactionFeeTinybar: 100_000_000n, amountOutMin: 990n, deadlineSec: 1600n, gas: 300_000n, scheduleMemo: "pitch-1234", expirationSec: 1540n, waitForExpiry: false, strictDecode: true }; }
function published(body = built()) { return { pitchId: "pitch-1234", requestSeq: 1, requestPayer: "0.0.9", amountTinybar: 100n, target: "USDC" as const, createdAtMs: 1_000_000, validStartSec: 1000n, transactionId: "0.0.8@1000.000000001", scheduleId: body.scheduleId, expirationSec: body.expirationSec, body, bodyHash: bodyHash(body), verdictsFrom: 0, state: "published" as const }; }
function verdict(sequenceNumber: number, agent: string, vote: "yes" | "no", body = built(), sig = "a".repeat(128)): TopicMessage { return { sequenceNumber, consensusTimestamp: "1001.0", payerAccountId: "0.0.1", chunkTotal: 1, messageBase64: encoded({ payload: { v: 1, agent, pitchId: "pitch-1234", scheduleId: body.scheduleId, bodyHash: bodyHash(body), vote, reasons: ["risk"], atMs: 1 }, sig }) }; }
function harness(initial = emptyProposerJournal(), deleteStatus = "SUCCESS", configOverride = config) {
  let journal: ProposerJournal = initial; const calls: string[] = []; const body = built(); let nowMs = 1_000_000; let failSave: ((value: ProposerJournal) => boolean) | null = null;
  let quote = { amountInTinybar: 100n, to: "USDC" as const, amountOut: 1_000n, fetchedAtMs: 1_000_000 };
  const mirror: MirrorPort = { getSchedule: async () => ({ scheduleId: body.scheduleId, payerAccountId: body.payerAccountId, creatorAccountId: "0.0.8", memo: body.scheduleMemo, expirationSec: body.expirationSec, waitForExpiry: false, executedTimestamp: null, deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x" }), listOpenTreasurySchedules: async () => [], treasuryOutflowLast24hTinybar: async () => 0n, treasuryBalanceTinybar: async () => 1_000_000_000n, accountBalanceTinybar: async () => 1_000_000_000n, accountKey: async () => null, topicSubmitKey: async () => null, topicMessagesAfter: async () => [], topicMessagesPage: async () => [], latestTopicMessages: async () => [], topicHeadSequence: async () => 0, topicMessage: async () => request, payerWasCreatedBy: async () => true, transactionById: async () => ({ result: "SUCCESS", scheduleId: body.scheduleId, consensusTimestamp: "1000.0" }), scheduledInnerResult: async () => null, latestTransactionTimestamp: async () => 1000n, simulateContractCall: async () => { calls.push("simulate"); return { ok: true }; } };
  const proposer = new Proposer(configOverride, { mirror, dex: { quoteHbarToToken: async () => quote }, market: { readPeg: async () => ({ spotAmountIn: 1_000_000n, spotAmountOut: 1_000_000n, decimalsIn: 6, decimalsOut: 6, twapTick: 0, twapToken0IsUsdc: true, fetchedAtMs: nowMs }), readStress: async () => ({ ethUsd30mPct: 0, btcEth30mPct: 0, fetchedAtMs: nowMs }) }, decoder: { decode: () => ({ body }) }, journal: { load: async () => structuredClone(journal), save: async (value) => { calls.push("save"); if (failSave?.(value)) throw new Error("crash before save"); journal = structuredClone(value); } }, ledger: { newTransactionId: () => "0.0.8@1000.000000001", buildSwapCalldata: () => "0x00", createSwapSchedule: async () => { calls.push("create"); return { scheduleId: body.scheduleId }; }, deleteSchedule: async () => { calls.push("delete"); return { status: deleteStatus }; }, publishProposal: async () => { calls.push("publish"); } }, verifier: { verify: (key, _payload, sig) => key === "claude-key" && sig === "a".repeat(128) || key === "gpt-key" && sig === "b".repeat(128) }, committee, clock: { nowMs: () => nowMs } });
  return { proposer, calls: () => calls, journal: () => journal, mirror, setNow: (value: number) => { nowMs = value; }, setQuote: (value: typeof quote) => { quote = value; }, failSave: (when: ((value: ProposerJournal) => boolean) | null) => { failSave = when; } };
}

describe("Proposer", () => {
  it("writes creating with its transaction id before ScheduleCreate", async () => {
    const h = harness(); await h.proposer.tick();
    expect(h.calls().indexOf("save")).toBeLessThan(h.calls().indexOf("create"));
    expect(h.journal().proposals[0]).toMatchObject({ state: "created", transactionId: "0.0.8@1000.000000001" });
  });
  it("takes policy time after concurrent reads, so a fresh quote one millisecond after tick start is proposed", async () => {
    const h = harness(); h.mirror.treasuryBalanceTinybar = async () => { h.setNow(1_000_001); return 1_000_000_000n; };
    h.setQuote({ amountInTinybar: 100n, to: "USDC", amountOut: 1_000n, fetchedAtMs: 1_000_001 });
    await h.proposer.tick(); expect(h.calls()).toContain("create"); expect(h.journal().skips).toEqual([]);
  });
  it("recovers a creating schedule from the mirror without creating another", async () => {
    const h = harness({ ...emptyProposerJournal(), requestCursor: 1, proposals: [{ pitchId: "pitch-1234", requestSeq: 1, requestPayer: "0.0.9", amountTinybar: 100n, target: "USDC", createdAtMs: 1, validStartSec: 1000n, transactionId: "0.0.8@1000.000000001", state: "creating" }] });
    await h.proposer.tick(); expect(h.calls()).not.toContain("create"); expect(h.journal().proposals[0]!.state).toBe("created");
  });
  it("never creates while another proposer schedule is open", async () => {
    const h = harness(); h.mirror.listOpenTreasurySchedules = async () => ["0.0.99"];
    await h.proposer.tick(); expect(h.calls()).not.toContain("create");
  });
  it("publishes only after the decoded body hash is known", async () => {
    const body = built(); const h = harness({ ...emptyProposerJournal(), requestCursor: 1, proposals: [{ pitchId: "pitch-1234", requestSeq: 1, requestPayer: "0.0.9", amountTinybar: 100n, target: "USDC", createdAtMs: 1, validStartSec: 1000n, scheduleId: body.scheduleId, expirationSec: body.expirationSec, body, state: "created" }] });
    await h.proposer.tick(); expect(h.calls()).toContain("publish"); expect(h.journal().proposals[0]!.bodyHash).toBe(bodyHash(body));
  });
  it("records the verdict topic head at publication instead of the stale journal cursor", async () => {
    const body = built(); const { verdictsFrom: _unset, ...created } = published(body);
    const h = harness({ ...emptyProposerJournal(), verdictCursor: 3, requestCursor: 1, proposals: [{ ...created, state: "created" as const }] });
    h.mirror.topicHeadSequence = async () => 42;
    await h.proposer.tick(); expect(h.journal().proposals[0]!.verdictsFrom).toBe(42);
  });
  it("counts verdicts sent after a published envelope whose state save crashed: the retry keeps the first verdict cursor", async () => {
    const body = built(); const { verdictsFrom: _unset, ...created } = published(body);
    const h = harness({ ...emptyProposerJournal(), requestCursor: 1, proposals: [{ ...created, state: "created" as const }] });
    const topic: TopicMessage[] = [];
    h.mirror.topicHeadSequence = async () => topic.at(-1)?.sequenceNumber ?? 5;
    h.mirror.topicMessagesAfter = async (_topicId, afterSeq) => topic.filter((message) => message.sequenceNumber > afterSeq);
    h.failSave((value) => value.proposals[0]!.state === "published");
    await expect(h.proposer.tick()).rejects.toThrow("crash before save");
    expect(h.calls().filter((call) => call === "publish")).toHaveLength(1);
    // The agents answer the first envelope before the proposer restarts.
    topic.push(verdict(6, "claude", "no", body), verdict(7, "gpt", "no", body, "b".repeat(128)));
    h.failSave(null);
    await h.proposer.tick(); expect(h.journal().proposals[0]).toMatchObject({ state: "published", verdictsFrom: 5 });
    await h.proposer.tick(); expect(h.calls()).toContain("delete"); expect(h.journal().proposals[0]).toMatchObject({ state: "rejected", reasons: ["yes:0", "no:2"] });
  });
  it("fails a missing creating transaction only after the mirror clock passes its recovery window", async () => {
    const record = { pitchId: "pitch-1234", requestSeq: 1, requestPayer: "0.0.9", amountTinybar: 100n, target: "USDC" as const, createdAtMs: 1_000_000, validStartSec: 1000n, transactionId: "0.0.8@1000.000000001", state: "creating" as const };
    const h = harness({ ...emptyProposerJournal(), proposals: [record] }); h.mirror.transactionById = async () => null;
    await h.proposer.tick(); expect(h.journal().proposals[0]!.state).toBe("creating");
    h.mirror.latestTransactionTimestamp = async () => 1181n; await h.proposer.tick(); expect(h.journal().proposals[0]!.state).toBe("failed"); expect(h.calls()).not.toContain("create");
  });
  it("does not create while a journal proposal is unresolved", async () => {
    const body = built(); const h = harness({ ...emptyProposerJournal(), proposals: [{ ...published(body), state: "created" as const }] });
    await h.proposer.tick(); expect(h.calls()).not.toContain("create");
  });
  it("deletes a created schedule whose decoded fields differ and never publishes it", async () => {
    const body = built(); const h = harness({ ...emptyProposerJournal(), proposals: [{ ...published(body), state: "created" as const }] });
    h.mirror.getSchedule = async () => ({ scheduleId: body.scheduleId, payerAccountId: body.payerAccountId, creatorAccountId: "0.0.8", memo: body.scheduleMemo, expirationSec: body.expirationSec, waitForExpiry: false, executedTimestamp: null, deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x" });
    await h.proposer.tick(); expect(h.calls()).not.toContain("delete");
    // The decoder output is the only comparison input; changing its recipient turns this test red.
    const tampered = harness({ ...emptyProposerJournal(), proposals: [{ ...published(body), state: "created" as const, body: { ...body, recipientEvmAddress: address("9") } }] });
    await tampered.proposer.tick(); expect(tampered.calls()).toContain("delete"); expect(tampered.calls()).not.toContain("publish"); expect(tampered.journal().proposals[0]!.state).toBe("selfRejected");
  });
  it("records swapFailed when a body-mismatch deletion finds an already-executed reverted schedule", async () => {
    const body = built(); const h = harness({ ...emptyProposerJournal(), proposals: [{ ...published(body), state: "created" as const, body: { ...body, recipientEvmAddress: address("9") } }] }, "SCHEDULE_ALREADY_EXECUTED");
    h.mirror.scheduledInnerResult = async () => "CONTRACT_REVERT_EXECUTED";
    await h.proposer.tick();
    expect(h.calls()).toContain("delete"); expect(h.journal().proposals[0]).toMatchObject({ state: "swapFailed", outcome: "CONTRACT_REVERT_EXECUTED" });
  });
  it("counts no verdicts received in separate ticks from its publication cursor", async () => {
    const body = built(); const h = harness({ ...emptyProposerJournal(), proposals: [published(body)] });
    // The fake honours the cursor like the mirror: a tick that tallies only newly read messages never sees both "no".
    const topic = [verdict(1, "claude", "no", body)];
    h.mirror.topicMessagesAfter = async (_topicId, afterSeq) => topic.filter((message) => message.sequenceNumber > afterSeq);
    await h.proposer.tick(); expect(h.calls()).not.toContain("delete");
    topic.push(verdict(2, "gpt", "no", body, "b".repeat(128)));
    await h.proposer.tick(); expect(h.calls()).toContain("delete"); expect(h.journal().proposals[0]!.state).toBe("rejected");
  });
  it("ignores forged, unknown, duplicate and mismatched verdicts", async () => {
    const body = built(); const h = harness({ ...emptyProposerJournal(), proposals: [published(body)] });
    h.mirror.topicMessagesAfter = async () => [verdict(1, "claude", "no", body), verdict(2, "claude", "no", body), verdict(3, "gpt", "no", body, "f".repeat(128)), verdict(4, "intruder", "no", body), verdict(5, "gpt", "no", { ...body, scheduleId: "0.0.99" }, "b".repeat(128)), verdict(6, "claude", "no", body, "b".repeat(128))];
    await h.proposer.tick(); expect(h.calls()).not.toContain("delete");
  });
  it("reads the actual outcome when ScheduleDelete reports already executed", async () => {
    const body = built(); const h = harness({ ...emptyProposerJournal(), proposals: [published(body)] }, "SCHEDULE_ALREADY_EXECUTED"); let reads = 0;
    h.mirror.topicMessagesAfter = async () => [verdict(1, "claude", "no", body), verdict(2, "gpt", "no", body, "b".repeat(128))];
    h.mirror.getSchedule = async () => ({ scheduleId: body.scheduleId, payerAccountId: body.payerAccountId, creatorAccountId: "0.0.8", memo: body.scheduleMemo, expirationSec: body.expirationSec, waitForExpiry: false, executedTimestamp: ++reads === 1 ? null : "1001.0", deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x" }); h.mirror.scheduledInnerResult = async () => "SUCCESS";
    await h.proposer.tick(); expect(h.journal().proposals[0]).toMatchObject({ state: "executed", outcome: "SUCCESS" });
  });
  it("records the inner result when the schedule is already executed", async () => {
    const body = built(); const h = harness({ ...emptyProposerJournal(), proposals: [published(body)] });
    h.mirror.getSchedule = async () => ({ scheduleId: body.scheduleId, payerAccountId: body.payerAccountId, creatorAccountId: "0.0.8", memo: body.scheduleMemo, expirationSec: body.expirationSec, waitForExpiry: false, executedTimestamp: "1001.0", deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x" }); h.mirror.scheduledInnerResult = async () => "SUCCESS";
    await h.proposer.tick(); expect(h.journal().proposals[0]).toMatchObject({ state: "executed", outcome: "SUCCESS" });
  });
  it("records a reverted executed schedule as swapFailed rather than executed", async () => {
    const body = built(); const h = harness({ ...emptyProposerJournal(), proposals: [published(body)] });
    h.mirror.getSchedule = async () => ({ scheduleId: body.scheduleId, payerAccountId: body.payerAccountId, creatorAccountId: "0.0.8", memo: body.scheduleMemo, expirationSec: body.expirationSec, waitForExpiry: false, executedTimestamp: "1001.0", deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x" }); h.mirror.scheduledInnerResult = async () => "CONTRACT_REVERT_EXECUTED";
    await h.proposer.tick(); expect(h.journal().proposals[0]).toMatchObject({ state: "swapFailed", outcome: "CONTRACT_REVERT_EXECUTED" });
  });
  it("records a reverted outcome after ScheduleDelete raced execution as swapFailed", async () => {
    const body = built(); const h = harness({ ...emptyProposerJournal(), proposals: [published(body)] }, "SCHEDULE_ALREADY_EXECUTED"); let reads = 0;
    h.mirror.topicMessagesAfter = async () => [verdict(1, "claude", "no", body), verdict(2, "gpt", "no", body, "b".repeat(128))];
    h.mirror.getSchedule = async () => ({ scheduleId: body.scheduleId, payerAccountId: body.payerAccountId, creatorAccountId: "0.0.8", memo: body.scheduleMemo, expirationSec: body.expirationSec, waitForExpiry: false, executedTimestamp: ++reads === 1 ? null : "1001.0", deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x" }); h.mirror.scheduledInnerResult = async () => "CONTRACT_REVERT_EXECUTED";
    await h.proposer.tick(); expect(h.journal().proposals[0]).toMatchObject({ state: "swapFailed", outcome: "CONTRACT_REVERT_EXECUTED" });
  });
  it("skips a simulation revert but leaves a transport error for the next tick", async () => {
    const h = harness(); h.mirror.simulateContractCall = async () => ({ ok: false, reason: "CONTRACT_REVERT_EXECUTED" }); await h.proposer.tick(); expect(h.journal().skips.at(-1)?.reason).toBe("simulation revert"); expect(h.calls()).not.toContain("create");
    const retry = harness(); retry.mirror.simulateContractCall = async () => { throw new Error("mirror 503"); }; await expect(retry.proposer.tick()).rejects.toThrow("mirror 503"); expect(retry.journal().requestCursor).toBe(0);
  });
  it("normalizes mixed-case policy addresses and selector before comparing decoded bodies", async () => {
    const mixed = { ...config, policy: { ...policy, routerEvmAddress: address("A"), swapSelector: "0x7FF36AB5", whbarEvmAddress: address("B"), tokenEvmAddress: { USDC: address("C"), SAUCE: address("D") } } };
    const h = harness(undefined, "SUCCESS", mixed); await h.proposer.tick(); await h.proposer.tick();
    expect(h.calls()).toContain("publish"); expect(h.calls()).not.toContain("delete");
  });
  it("skips an unsponsored payer, caches a positive sponsor check, and allows configured test payers", async () => {
    const rejected = harness(); rejected.mirror.payerWasCreatedBy = async () => false;
    await rejected.proposer.tick(); expect(rejected.journal().skips.at(-1)?.reason).toBe("unsponsored payer");
    const sponsored = harness(); sponsored.mirror.payerWasCreatedBy = async () => true;
    await sponsored.proposer.tick(); expect(sponsored.journal().sponsoredPayers).toEqual([request.payerAccountId]);
    const allowed = harness(undefined, "SUCCESS", { ...config, extraAllowedPayers: [request.payerAccountId] }); allowed.mirror.payerWasCreatedBy = async () => { throw new Error("must not check allowlist"); };
    await allowed.proposer.tick(); expect(allowed.calls()).toContain("create");
  });
  it("accepts a visitor created by the web sponsor and rejects outsiders", async () => {
    const web = harness(undefined, "SUCCESS", { ...config, visitorSponsorAccountIds: ["0.0.77"] }); web.mirror.payerWasCreatedBy = async (_payer, sponsor) => sponsor === "0.0.77";
    await web.proposer.tick(); expect(web.calls()).toContain("create");
    const outsider = harness(undefined, "SUCCESS", { ...config, visitorSponsorAccountIds: ["0.0.77"] }); outsider.mirror.payerWasCreatedBy = async () => false;
    await outsider.proposer.tick(); expect(outsider.journal().skips.at(-1)?.reason).toBe("unsponsored payer");
  });
  it.each([
    ["malformed", () => ({ journal: emptyProposerJournal(), message: { ...request, messageBase64: "not-json" }, reason: "malformed" })],
    ["multi-chunk", () => ({ journal: emptyProposerJournal(), message: { ...request, chunkTotal: 2 }, reason: "chunked" })],
    ["duplicate pitch id", () => ({ journal: { ...emptyProposerJournal(), proposals: [{ ...published(), state: "failed" as const }] }, message: request, reason: "duplicate pitchId" })],
    ["per-pitch cap", () => ({ journal: emptyProposerJournal(), message: { ...request, messageBase64: encoded({ pitchId: "pitch-1234", action: { kind: "swap", to: "USDC", amountTinybar: "1001" }, thesis: "safe" }) }, reason: "per-pitch cap" })],
    ["stale", () => ({ journal: emptyProposerJournal(), message: { ...request, consensusTimestamp: "invalid" }, reason: "stale" })],
    ["below minimum", () => ({ journal: emptyProposerJournal(), message: request, reason: "below minimum", config: { ...config, minPitchTinybar: 101n } })],
  ])("skips %s requests, advances the cursor, and spends no HBAR", async (_name, arrange) => {
    const setup = arrange(); const h = harness(setup.journal, "SUCCESS", (setup as { config?: ProposerConfig }).config ?? config); h.mirror.topicMessage = async (_topic, sequence) => sequence === 1 ? setup.message : null;
    await h.proposer.tick(); expect(h.calls()).not.toContain("create"); expect(h.journal().requestCursor).toBe(1); expect(h.journal().skips.at(-1)?.reason).toBe(setup.reason);
  });
  it("skips daily and schedule-budget requests before ScheduleCreate", async () => {
    const daily = harness(); daily.mirror.treasuryOutflowLast24hTinybar = async () => 9_901n; await daily.proposer.tick(); expect(daily.calls()).not.toContain("create"); expect(daily.journal().skips.at(-1)?.reason).toBe("DAILY_CAP");
    const records = ["old-a", "old-b", "old-c"].map((pitchId, index) => ({ ...published({ ...built(`0.0.${20 + index}`), scheduleMemo: pitchId }), pitchId, requestSeq: index + 10, state: "failed" as const })); const limited = harness({ ...emptyProposerJournal(), proposals: records });
    await limited.proposer.tick(); expect(limited.calls()).not.toContain("create"); expect(limited.journal().skips.at(-1)?.reason).toBe("schedule budget");
  });
  it("holds a DAILY_CAP request for an outstanding schedule instead of advancing its cursor", async () => {
    const outstanding = { ...published(), pitchId: "older", state: "executed" as const, body: { ...built(), scheduleMemo: "older", payableTinybar: 9_950n } };
    const h = harness({ ...emptyProposerJournal(), proposals: [outstanding] });
    await h.proposer.tick(); expect(h.calls()).not.toContain("create"); expect(h.journal().requestCursor).toBe(0);
  });
  it("holds a request at the hourly schedule limit until the hour elapses", async () => {
    const prior = { ...published(), pitchId: "older", state: "failed" as const };
    const h = harness({ ...emptyProposerJournal(), proposals: [prior] }, "SUCCESS", { ...config, maxSchedulesPerHour: 1, maxRequestAgeSec: 10_000 });
    await h.proposer.tick(); expect(h.calls()).not.toContain("create"); expect(h.journal().requestCursor).toBe(0);
    h.setNow(4_600_001); h.setQuote({ amountInTinybar: 100n, to: "USDC", amountOut: 1_000n, fetchedAtMs: 4_600_001 }); await h.proposer.tick(); expect(h.calls()).toContain("create");
  });
  it("keeps a swap-failed schedule in the reservation sum until its expiry window closes", async () => {
    const outstanding = { ...published(), pitchId: "older", state: "swapFailed" as const, body: { ...built(), scheduleMemo: "older", payableTinybar: 9_950n } };
    const h = harness({ ...emptyProposerJournal(), proposals: [outstanding] });
    await h.proposer.tick(); expect(h.calls()).not.toContain("create"); expect(h.journal().requestCursor).toBe(0);
  });
  it("holds the cap for a journal proposal through its expiry + 60 s second and opens the waiting request one second later", async () => {
    const E = 1540; const held = { ...published(), pitchId: "older", state: "executed" as const, body: { ...built(), scheduleMemo: "older", payableTinybar: 9_950n } };
    const h = harness({ ...emptyProposerJournal(), proposals: [held] });
    const at = (sec: number) => { h.setNow(sec * 1000); h.setQuote({ amountInTinybar: 100n, to: "USDC", amountOut: 1_000n, fetchedAtMs: sec * 1000 }); };
    at(E + 60); await h.proposer.tick(); expect(h.calls()).not.toContain("create"); expect(h.journal().requestCursor).toBe(0); expect(h.journal().skips).toEqual([]);
    at(E + 61); await h.proposer.tick(); expect(h.calls()).toContain("create");
  });
  it("enforces the payer budget before ScheduleCreate", async () => {
    const records = [1, 2, 3].map((n) => ({ ...published({ ...built(`0.0.${n + 20}`), scheduleMemo: `old-${n}` }), pitchId: `old-${n}`, state: "failed" as const }));
    const h = harness({ ...emptyProposerJournal(), proposals: records }, "SUCCESS", { ...config, maxSchedulesPerDay: 4 }); await h.proposer.tick();
    expect(h.journal().skips.at(-1)?.reason).toBe("payer budget"); expect(h.calls()).not.toContain("create");
  });
  it("skips a request when the treasury cannot cover its amount plus gas reserve", async () => {
    const h = harness(); h.mirror.treasuryBalanceTinybar = async () => 100_000_099n; await h.proposer.tick();
    expect(h.journal().skips.at(-1)?.reason).toBe("treasury balance"); expect(h.calls()).not.toContain("create");
  });
  it("marks created and published schedules expired after their grace window", async () => {
    const body = { ...built(), expirationSec: 900n };
    const created = harness({ ...emptyProposerJournal(), proposals: [{ ...published(body), state: "created" as const }] }); await created.proposer.tick(); expect(created.journal().proposals[0]!.state).toBe("expired");
    const publishedRecord = { ...published(body), state: "published" as const };
    const publishedHarness = harness({ ...emptyProposerJournal(), proposals: [publishedRecord] }); await publishedHarness.proposer.tick(); expect(publishedHarness.journal().proposals[0]!.state).toBe("expired");
  });
  it("eventually reaches a valid request behind one malformed message and 600 garbage messages", async () => {
    const h = harness(); h.mirror.topicMessage = async (_topic, sequence) => sequence <= 601 ? { ...request, sequenceNumber: sequence, messageBase64: "not-json" } : { ...request, sequenceNumber: sequence };
    await h.proposer.tick(); await h.proposer.tick(); await h.proposer.tick(); await h.proposer.tick();
    expect(h.calls()).toContain("create"); expect(h.journal().requestCursor).toBe(602);
  });
  it("writes skipped requests once per tick and retains only the latest hundred", async () => {
    const h = harness(); h.mirror.topicMessage = async (_topic, sequence) => sequence <= 200 ? { ...request, sequenceNumber: sequence, messageBase64: "not-json" } : null;
    await h.proposer.tick(); expect(h.calls().filter((call) => call === "save")).toHaveLength(1); expect(h.journal().skipCount).toBe(200); expect(h.journal().skips).toHaveLength(100);
  });
  it("does not reserve failed, self-rejected or creating records", async () => {
    const stale = { ...published(), pitchId: "old-pitch", body: { ...built(), scheduleMemo: "old-pitch", payableTinybar: 9_950n }, state: "failed" as const }; const h = harness({ ...emptyProposerJournal(), proposals: [stale] });
    await h.proposer.tick(); expect(h.calls()).toContain("create");
  });
});
