import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { buildDeliberateInput, Deliberate, emptyProposerJournal, Proposer, TopicVerdictHistory, type CommitteeMember, type DecisionStorePort, type MirrorPort, type MirrorSchedule, type OutstandingPort, type PriorDecision, type ProposerJournal, type ProposerLedgerPort, type TopicMessage } from "@three-keys/application";
import { bodyHash, canonicalVerdictPayload, proposalEnvelopeJson, type PegReading, type PolicyConfig, type VerdictPayload } from "@three-keys/domain";
import { HederaProposerLedger, toScheduledSwapBody } from "@three-keys/infrastructure";
import { describe, expect, it } from "vitest";

// proto is a dependency of the SDK, not of the workspace: resolve it next to the SDK, as the infrastructure tests do.
const requireFromSdk = createRequire(createRequire(new URL("../../../packages/infrastructure/src/index.ts", import.meta.url)).resolve("@hiero-ledger/sdk"));
const { proto } = requireFromSdk("@hiero-ledger/proto") as { proto: any };

const topics = { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" };
const labels = ["claude", "gpt", "gemini"] as const;
const scheduleFixture = "CICEr18a9gEKBBjAlgEQgLUYGICEr18i5AF/82q1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABLUWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAsshUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGsRrf8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADrSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFUk=";
const policy: PolicyConfig = {
  treasuryAccountId: "0.0.11716692", treasuryEvmAddress: "0x0000000000000000000000000000000000b2c854",
  routerEvmAddress: "0x0000000000000000000000000000000000004b40", swapSelector: "0x7ff36ab5",
  whbarEvmAddress: "0x0000000000000000000000000000000000003ad2",
  tokenEvmAddress: { USDC: "0x0000000000000000000000000000000000001549", SAUCE: "0x000000000000000000000000000000000000022f" },
  perPitchCapTinybar: 1_000n, dailyCapTinybar: 10_000n, maxSlippageBps: 200, maxQuoteAgeMs: 60_000,
  maxDeadlineWindowSec: 900, maxGas: 400_000n, maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50,
  maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600,
};
const validPeg = (fetchedAtMs: number): PegReading => ({ spotAmountIn: 1_000_000n, spotAmountOut: 1_000_000n, decimalsIn: 6, decimalsOut: 6, twapTick: 0, twapToken0IsUsdc: true, fetchedAtMs });
const signerKey = (label: string): string => `agent-key-${label}`;
const verdictSignature = (publicKey: string, payloadJson: string): string => createHash("sha256").update(`${publicKey}:${payloadJson}`).digest("hex").repeat(2);

class MemoryDecisions implements DecisionStorePort {
  private records: PriorDecision[] = [];
  async list(): Promise<PriorDecision[]> { return this.records.map((record) => ({ ...record, ...(record.verdict === undefined ? {} : { verdict: { ...record.verdict } }) })); }
  async markInflight(pitchId: string, scheduleId: string): Promise<void> { this.records.push({ pitchId, scheduleId, status: "inflight", vote: null, published: false }); }
  async markFinal(pitchId: string, scheduleId: string, vote: "yes" | "no", verdict?: { bodyHash: string; reasons: string[] }): Promise<void> {
    const next: PriorDecision = { pitchId, scheduleId, status: "final", vote, published: false, ...(verdict === undefined ? {} : { verdict }), publishAttempts: 0, abandoned: false };
    this.records = this.records.map((record) => record.pitchId === pitchId && record.scheduleId === scheduleId ? next : record);
    if (!this.records.some((record) => record.pitchId === pitchId && record.scheduleId === scheduleId)) this.records.push(next);
  }
  async markPublishAttempt(pitchId: string, scheduleId: string): Promise<void> { this.records = this.records.map((record) => record.pitchId === pitchId && record.scheduleId === scheduleId ? { ...record, publishAttempts: (record.publishAttempts ?? 0) + 1 } : record); }
  async markPublished(pitchId: string, scheduleId: string): Promise<void> { this.records = this.records.map((record) => record.pitchId === pitchId && record.scheduleId === scheduleId ? { ...record, published: true } : record); }
  async markAbandoned(pitchId: string, scheduleId: string): Promise<void> { this.records = this.records.map((record) => record.pitchId === pitchId && record.scheduleId === scheduleId ? { ...record, abandoned: true } : record); }
}

class MemoryOutstanding implements OutstandingPort {
  private readonly entries = new Map<string, { amount: bigint; expires: bigint }>();
  async reserve(scheduleId: string, payableTinybar: bigint, expirationSec: bigint): Promise<void> { this.entries.set(scheduleId, { amount: payableTinybar, expires: expirationSec }); }
  async ownOutstandingSignedTinybar(nowSec: bigint): Promise<bigint> { return [...this.entries.values()].filter((entry) => entry.expires >= nowSec).reduce((total, entry) => total + entry.amount, 0n); }
}

class World {
  nowMs = 1_000_000;
  treasuryBalanceTinybar = 1_000_000_000n;
  tamperCreatedBody = false;
  verdictReadLimit: number | null = null;
  journal: ProposerJournal = emptyProposerJournal();
  readonly committee: CommitteeMember[] = labels.map((label) => ({ name: label, label, hederaPubkey: signerKey(label), hederaAccount: "0.0.1", vendor: label, model: "offline", agentContext: `${label} policy` }));
  readonly messageTopics = new Map<string, TopicMessage[]>(Object.values(topics).map((topic) => [topic, []]));
  readonly schedules = new Map<string, { schedule: MirrorSchedule; innerResult: string | null; signers: string[] }>();
  readonly llmCalls = new Map<string, number>(labels.map((label) => [label, 0]));
  readonly calldata = new HederaProposerLedger({} as never, "0.0.8", {} as never, "0.0.19264", topics.proposals);
  private signRequests = 0;
  private readonly signWaiters: (() => void)[] = [];

  submitPitch(): void {
    this.append(topics.requests, "0.0.777", JSON.stringify({ pitchId: "pitch-1234", action: { kind: "swap", to: "USDC", amountTinybar: "100" }, thesis: "offline evidence" }));
  }

  private append(topic: string, payerAccountId: string, message: string): void {
    const messages = this.messageTopics.get(topic)!;
    messages.push({ sequenceNumber: messages.length + 1, consensusTimestamp: "1000.0", payerAccountId, messageBase64: Buffer.from(message).toString("base64"), chunkTotal: 1 });
  }

  mirror(): MirrorPort {
    return {
      getSchedule: async (scheduleId) => this.schedules.get(scheduleId)?.schedule ?? null,
      listOpenTreasurySchedules: async () => [...this.schedules.values()].filter((entry) => entry.schedule.executedTimestamp === null && !entry.schedule.deleted).map((entry) => entry.schedule.scheduleId),
      treasuryOutflowLast24hTinybar: async () => 0n, treasuryBalanceTinybar: async () => this.treasuryBalanceTinybar, accountBalanceTinybar: async () => this.treasuryBalanceTinybar,
      accountIdByEvmAddress: async () => null, accountKey: async () => null, topicSubmitKey: async () => null,
      topicMessagesAfter: async (topic, after) => {
        const messages = this.messageTopics.get(topic)!.filter((message) => message.sequenceNumber > after);
        if (topic !== topics.verdicts || this.verdictReadLimit === null) return messages;
        const limited = messages.slice(0, this.verdictReadLimit); this.verdictReadLimit = null;
        return limited;
      },
      topicMessagesPage: async (topic, after, limit) => (this.messageTopics.get(topic) ?? []).filter((message) => message.sequenceNumber > after).slice(0, limit),
      latestTopicMessages: async (topic, limit) => (this.messageTopics.get(topic) ?? []).slice(-limit).reverse(),
      topicHeadSequence: async (topic) => this.messageTopics.get(topic)!.length,
      topicMessage: async (topic, sequence) => this.messageTopics.get(topic)!.find((message) => message.sequenceNumber === sequence) ?? null,
      payerWasCreatedBy: async () => true, transactionById: async () => null,
      scheduledInnerResult: async () => [...this.schedules.values()][0]?.innerResult ?? null,
      latestTransactionTimestamp: async () => 1_000n, simulateContractCall: async () => ({ ok: true }),
    };
  }

  ledger(): ProposerLedgerPort {
    return {
      newTransactionId: () => "0.0.8@1000.000000001",
      buildSwapCalldata: (input) => this.calldata.buildSwapCalldata(input),
      createSwapSchedule: async (_transactionId, params) => {
        const scheduleId = "0.0.123";
        const raw = proto.SchedulableTransactionBody.decode(Buffer.from(scheduleFixture, "base64"));
        raw.transactionFee = params.maxTransactionFeeTinybar.toString(); raw.contractCall.amount = params.payableTinybar.toString(); raw.contractCall.gas = Number(params.gas);
        const calldata = Buffer.from(params.calldata.slice(2), "hex");
        if (this.tamperCreatedBody) { calldata.fill(0, 68, 100); Buffer.from("000000000000000000000000000000000000c0de", "hex").copy(calldata, 80); }
        raw.contractCall.functionParameters = calldata;
        const transactionBodyBase64 = Buffer.from(proto.SchedulableTransactionBody.encode(raw).finish()).toString("base64");
        this.schedules.set(scheduleId, { schedule: { scheduleId, payerAccountId: params.payerAccountId, creatorAccountId: "0.0.8", memo: params.scheduleMemo, expirationSec: params.expirationSec, waitForExpiry: false, executedTimestamp: null, deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64 }, innerResult: null, signers: [] });
        return { scheduleId };
      },
      deleteSchedule: async (scheduleId) => { const entry = this.schedules.get(scheduleId); if (entry === undefined) return { status: "INVALID_SCHEDULE_ID" }; if (entry.schedule.executedTimestamp !== null) return { status: "SCHEDULE_ALREADY_EXECUTED" }; entry.schedule.deleted = true; return { status: "SUCCESS" }; },
      publishProposal: async (json) => { this.append(topics.proposals, "0.0.8", json); },
    };
  }

  createProposer(): Proposer {
    return new Proposer({ treasuryId: policy.treasuryAccountId, proposerAccountId: "0.0.8", parentEnsName: "threekeys.eth", topics, policy, minPitchTinybar: 1n, dailyCapTinybar: 10_000n, maxSchedulesPerDay: 3, maxProposalsPerPayerPerDay: 3, extraAllowedPayers: [], llmDailyCapPerVisitor: 3, llmDailyCapTotal: 3, proposerSlippageBps: 100, gas: 400_000n, innerMaxFeeTinybar: 200_000_000n, scheduleLifetimeSec: 540, maxRequestAgeSec: 1_800 }, {
      mirror: this.mirror(), dex: { quoteHbarToToken: async (amountInTinybar, to) => ({ amountInTinybar, to, amountOut: 1_000n, fetchedAtMs: this.nowMs }) }, market: { readPeg: async () => validPeg(this.nowMs), readStress: async () => ({ ethUsd30mPct: 0, btcEth30mPct: 0, fetchedAtMs: this.nowMs }) }, decoder: { decode: toScheduledSwapBody }, journal: { load: async () => this.journal, save: async (journal) => { this.journal = structuredClone(journal); } }, ledger: this.ledger(), verifier: { verify: (publicKey, payloadJson, signature) => signature === verdictSignature(publicKey, payloadJson) }, committee: this.committee, clock: { nowMs: () => this.nowMs },
    });
  }

  createAgent(label: typeof labels[number], peg: PegReading): Deliberate {
    return new Deliberate({
      mirror: this.mirror(), decoder: { decode: toScheduledSwapBody }, dex: { quoteHbarToToken: async (amountInTinybar, to) => ({ amountInTinybar, to, amountOut: 1_000n, fetchedAtMs: this.nowMs }) }, market: { readPeg: async () => peg, readStress: async () => ({ ethUsd30mPct: 0, btcEth30mPct: 0, fetchedAtMs: this.nowMs }) }, decisions: new MemoryDecisions(), outstanding: new MemoryOutstanding(), llm: { complete: async () => { this.llmCalls.set(label, this.llmCalls.get(label)! + 1); return '{"vote":"yes","confidence":0.9,"reasons":["within policy"]}'; } }, verdicts: { publish: async (payload: VerdictPayload) => { const payloadJson = canonicalVerdictPayload(payload); this.append(topics.verdicts, label, `{"payload":${payloadJson},"sig":"${verdictSignature(signerKey(label), payloadJson)}"}`); } }, signer: { scheduleSign: async (scheduleId) => this.sign(label, scheduleId) }, verdictHistory: new TopicVerdictHistory({ mirror: this.mirror(), verifier: { verify: (publicKey, payloadJson, signature) => verdictSignature(publicKey, payloadJson) === signature }, members: labels.map((member) => ({ label: member, hederaPubkey: signerKey(member) })), topicId: topics.verdicts }), clock: { nowMs: () => this.nowMs }, config: policy, proposerAccountId: "0.0.8", agent: label, persona: `${label} policy`, sleep: async () => {},
    });
  }

  private async sign(label: string, scheduleId: string): Promise<{ status: string }> {
    this.signRequests += 1;
    if (this.signRequests < labels.length) await new Promise<void>((resolve) => this.signWaiters.push(resolve));
    else this.signWaiters.splice(0).forEach((resolve) => resolve());
    const entry = this.schedules.get(scheduleId)!;
    if (entry.schedule.deleted) return { status: "SCHEDULE_ALREADY_DELETED" };
    if (entry.schedule.executedTimestamp !== null) return { status: "SCHEDULE_ALREADY_EXECUTED" };
    entry.signers.push(label);
    if (entry.signers.length === 2) { entry.schedule.executedTimestamp = "1001.0"; entry.innerResult = "SUCCESS"; const decoded = toScheduledSwapBody(entry.schedule); if ("error" in decoded) throw new Error(decoded.error); this.treasuryBalanceTinybar -= decoded.body.payableTinybar; }
    return { status: "SUCCESS" };
  }

  async deliver(agent: Deliberate): Promise<void> {
    for (const proposal of this.messageTopics.get(topics.proposals)!) {
      const built = await buildDeliberateInput(proposal, this.mirror(), topics.requests);
      if ("input" in built) await agent.run(built.input);
    }
  }
}

describe("offline committee e2e", () => {
  it("valid pitch -> three yes-capable agents -> two signatures -> executed", async () => {
    const world = new World(); world.submitPitch(); const proposer = world.createProposer();
    await proposer.tick(); await proposer.tick();
    await Promise.all(labels.map((label) => world.deliver(world.createAgent(label, validPeg(world.nowMs)))));
    await proposer.tick();
    expect(world.llmCalls).toEqual(new Map([["claude", 1], ["gpt", 1], ["gemini", 1]]));
    expect(world.schedules.get("0.0.123")!.signers).toHaveLength(2);
    expect(world.journal.proposals[0]).toMatchObject({ state: "executed", outcome: "SUCCESS" });
    expect(world.treasuryBalanceTinybar).toBe(999_999_900n);
  });

  it("tampered created recipient -> nobody signs and treasury does not move", async () => {
    const world = new World(); world.tamperCreatedBody = true; world.submitPitch(); const proposer = world.createProposer();
    await proposer.tick(); await proposer.tick();
    for (const label of labels) await world.deliver(world.createAgent(label, validPeg(world.nowMs)));
    expect(world.journal.proposals[0]).toMatchObject({ state: "selfRejected", reasons: ["body mismatch"] });
    expect(world.messageTopics.get(topics.proposals)).toHaveLength(0);
    expect(world.schedules.get("0.0.123")!.signers).toEqual([]);
    expect(world.treasuryBalanceTinybar).toBe(1_000_000_000n);
  });

  it("compromised proposer publishes an envelope for a tampered body -> every agent refuses before its LLM, nobody signs", async () => {
    // Invariant 1: signers verify the decoded body themselves; the proposer's own self-check is bypassed here on purpose.
    const world = new World(); world.tamperCreatedBody = true; world.submitPitch(); const proposer = world.createProposer();
    await proposer.tick();
    const created = world.schedules.get("0.0.123")!.schedule; const decoded = toScheduledSwapBody(created);
    if ("error" in decoded) throw new Error(decoded.error);
    await world.ledger().publishProposal(proposalEnvelopeJson({ v: 1, pitchId: "pitch-1234", scheduleId: "0.0.123", bodyHash: bodyHash(decoded.body), requestSeq: 1 }));
    for (const label of labels) await world.deliver(world.createAgent(label, validPeg(world.nowMs)));
    const verdicts = world.messageTopics.get(topics.verdicts)!.map((message) => JSON.parse(Buffer.from(message.messageBase64, "base64").toString()).payload as VerdictPayload);
    expect(verdicts.map((verdict) => verdict.vote)).toEqual(["no", "no", "no"]);
    expect(verdicts.every((verdict) => verdict.reasons.includes("RECIPIENT"))).toBe(true);
    expect(world.llmCalls).toEqual(new Map([["claude", 0], ["gpt", 0], ["gemini", 0]]));
    expect(world.schedules.get("0.0.123")!.signers).toEqual([]);
    expect(world.treasuryBalanceTinybar).toBe(1_000_000_000n);
  });

  it("one-percent USDC depeg -> three no verdicts -> proposer deletes within three ticks", async () => {
    const world = new World(); world.submitPitch(); const proposer = world.createProposer(); const depeg = { ...validPeg(world.nowMs), spotAmountOut: 1_010_000n };
    await proposer.tick(); await proposer.tick();
    for (const label of labels) await world.deliver(world.createAgent(label, depeg));
    world.verdictReadLimit = 2;
    await proposer.tick();
    expect(world.llmCalls).toEqual(new Map([["claude", 0], ["gpt", 0], ["gemini", 0]]));
    expect(world.messageTopics.get(topics.verdicts)).toHaveLength(3);
    const verdicts = world.messageTopics.get(topics.verdicts)!.map((message) => JSON.parse(Buffer.from(message.messageBase64, "base64").toString()).payload as VerdictPayload);
    expect(verdicts.every((verdict) => verdict.reasons.includes("PEG"))).toBe(true);
    expect(world.schedules.get("0.0.123")!.signers).toEqual([]);
    expect(world.journal.proposals[0]).toMatchObject({ state: "rejected", reasons: ["yes:0", "no:2"] });
  });
});
