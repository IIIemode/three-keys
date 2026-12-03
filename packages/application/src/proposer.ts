import { bodyHash, canonicalJson, evaluatePolicy, parsePitch as domainParsePitch, proposalEnvelopeJson, proposerMinOut, tally, type PolicyConfig, type ScheduledSwapBody } from "@three-keys/domain";
import type { ClockPort, CommitteeMember, DexPort, MarketDeskPort, MirrorPort, ProposalRecord, ProposerJournal, ProposerJournalPort, ProposerLedgerPort, ScheduleDecoderPort, VerdictVerifierPort } from "./ports.js";

export type ProposerConfig = {
  treasuryId: string; proposerAccountId: string; parentEnsName: string;
  topics: { requests: string; proposals: string; verdicts: string };
  policy: PolicyConfig; minPitchTinybar: bigint; dailyCapTinybar: bigint;
  maxSchedulesPerDay: number; maxProposalsPerPayerPerDay: number;
  extraAllowedPayers: string[];
  llmDailyCapPerVisitor: number; llmDailyCapTotal: number;
  proposerSlippageBps: number; gas: bigint; innerMaxFeeTinybar: bigint; scheduleLifetimeSec: number; maxRequestAgeSec: number;
};

export type ProposerDeps = {
  mirror: MirrorPort; dex: DexPort; market: MarketDeskPort; decoder: ScheduleDecoderPort;
  journal: ProposerJournalPort; ledger: ProposerLedgerPort; verifier: VerdictVerifierPort;
  committee: CommitteeMember[]; clock: ClockPort; log?: (message: string) => void;
};

export function emptyProposerJournal(): ProposerJournal { return { requestCursor: 0, verdictCursor: 0, proposals: [], skips: [], skipCount: 0, sponsoredPayers: [] }; }

function decodeMessage(messageBase64: string): unknown | null {
  try { return JSON.parse(new TextDecoder().decode(Buffer.from(messageBase64, "base64"))); } catch { return null; }
}

function parsePitch(value: unknown): { pitchId: string; target: "USDC" | "SAUCE"; amountTinybar: bigint } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const action = raw.action;
  if (typeof raw.pitchId !== "string" || typeof action !== "object" || action === null || Array.isArray(action)) return null;
  const parsed = domainParsePitch(value) as { error?: string; pitchId?: string; action?: { to: "USDC" | "SAUCE"; amountTinybar: bigint } };
  return "error" in parsed || parsed.pitchId === undefined || parsed.action === undefined ? null : { pitchId: parsed.pitchId, target: parsed.action.to, amountTinybar: parsed.action.amountTinybar };
}

function sec(timestamp: string): bigint | null { const match = /^(\d+)(?:\.\d+)?$/.exec(timestamp); return match === null ? null : BigInt(match[1]!); }
function transactionStart(transactionId: string, fallback: bigint): bigint { const match = /@([0-9]+)\.[0-9]+$/.exec(transactionId); return match === null ? fallback : BigInt(match[1]!); }
function statusIsTerminal(state: ProposalRecord["state"]): boolean { return state === "selfRejected" || state === "rejected" || state === "executed" || state === "swapFailed" || state === "expired" || state === "failed"; }
function recordScheduledOutcome(record: ProposalRecord, outcome: string): void {
  record.state = outcome === "SUCCESS" ? "executed" : "swapFailed";
  record.outcome = outcome;
}
function sameBuiltBody(left: ScheduledSwapBody, right: ScheduledSwapBody): boolean {
  return canonicalJson({ ...left, scheduleId: "ignored" }) === canonicalJson({ ...right, scheduleId: "ignored" });
}
function validVerdict(value: unknown): value is { payload: { v: 1; agent: string; pitchId: string; scheduleId: string; bodyHash: string; vote: "yes" | "no"; reasons: string[]; atMs: number }; sig: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).sort().join(",") !== "payload,sig") return false;
  const record = value as Record<string, unknown>; const payload = record.payload;
  if (typeof record.sig !== "string" || !/^[0-9a-f]{128}$/i.test(record.sig) || typeof payload !== "object" || payload === null || Array.isArray(payload)) return false;
  const p = payload as Record<string, unknown>;
  return Object.keys(p).sort().join(",") === "agent,atMs,bodyHash,pitchId,reasons,scheduleId,v,vote" && p.v === 1 && typeof p.agent === "string" && typeof p.pitchId === "string" && typeof p.scheduleId === "string" && typeof p.bodyHash === "string" && (p.vote === "yes" || p.vote === "no") && Array.isArray(p.reasons) && p.reasons.every((reason) => typeof reason === "string") && Number.isSafeInteger(p.atMs);
}

/** Durable, single-flight proposer state machine. Every external unreadable value throws and is retried next tick. */
export class Proposer {
  private readonly config: ProposerConfig;
  private readonly log: (message: string) => void;
  constructor(config: ProposerConfig, private readonly deps: ProposerDeps) {
    this.config = {
      ...config,
      policy: {
        ...config.policy,
        treasuryEvmAddress: config.policy.treasuryEvmAddress.toLowerCase(), routerEvmAddress: config.policy.routerEvmAddress.toLowerCase(),
        swapSelector: config.policy.swapSelector.toLowerCase(), whbarEvmAddress: config.policy.whbarEvmAddress.toLowerCase(),
        tokenEvmAddress: { USDC: config.policy.tokenEvmAddress.USDC.toLowerCase(), SAUCE: config.policy.tokenEvmAddress.SAUCE.toLowerCase() },
      },
    };
    this.log = deps.log ?? (() => {});
  }

  async tick(): Promise<void> {
    const journal = (await this.deps.journal.load()) ?? emptyProposerJournal();
    const unresolved = journal.proposals.find((proposal) => !statusIsTerminal(proposal.state));
    if (unresolved !== undefined) { await this.resolve(journal, unresolved); return; }
    await this.openNext(journal);
  }

  private async save(journal: ProposerJournal): Promise<void> { await this.deps.journal.save(journal); }
  private skip(journal: ProposerJournal, sequence: number, reason: string): void {
    journal.requestCursor = sequence; journal.skipCount += 1; journal.skips.push({ requestSeq: sequence, reason, atMs: this.deps.clock.nowMs() });
    if (journal.skips.length > 100) journal.skips.splice(0, journal.skips.length - 100);
    this.log(`skipped request ${sequence}: ${reason}`);
  }

  private async resolve(journal: ProposerJournal, record: ProposalRecord): Promise<void> {
    const nowSec = BigInt(Math.floor(this.deps.clock.nowMs() / 1000));
    if (record.state === "creating") {
      const tx = await this.deps.mirror.transactionById(record.transactionId!);
      if (tx !== null && tx.result === "SUCCESS" && tx.scheduleId !== null) { record.scheduleId = tx.scheduleId; record.state = "created"; await this.save(journal); return; }
      if (tx !== null && tx.result !== "SUCCESS") { record.state = "failed"; record.outcome = tx.result; await this.save(journal); return; }
      if (tx === null && await this.deps.mirror.latestTransactionTimestamp() > record.validStartSec + 180n) { record.state = "failed"; record.outcome = "not found"; await this.save(journal); }
      return;
    }
    if (record.state === "created") { await this.publishCreated(journal, record, nowSec); return; }
    await this.resolvePublished(journal, record, nowSec);
  }

  private async publishCreated(journal: ProposerJournal, record: ProposalRecord, nowSec: bigint): Promise<void> {
    const schedule = await this.deps.mirror.getSchedule(record.scheduleId!);
    if (schedule === null) return;
    if (schedule.deleted) { record.state = "selfRejected"; record.reasons = ["deleted"]; await this.save(journal); return; }
    if (record.expirationSec !== undefined && nowSec > record.expirationSec + 30n) { record.state = "expired"; await this.save(journal); return; }
    const decoded = this.deps.decoder.decode(schedule);
    if ("error" in decoded || record.body === undefined || !sameBuiltBody(record.body, decoded.body)) {
      const deletion = await this.deps.ledger.deleteSchedule(record.scheduleId!);
      if (deletion.status !== "SUCCESS") {
        if (deletion.status === "SCHEDULE_ALREADY_DELETED") { record.state = "selfRejected"; record.reasons = ["body mismatch"]; await this.save(journal); return; }
        if (deletion.status === "SCHEDULE_ALREADY_EXECUTED") { const result = await this.deps.mirror.scheduledInnerResult(record.transactionId!); if (result !== null) { recordScheduledOutcome(record, result); await this.save(journal); } return; }
        throw new Error(`schedule delete ${deletion.status}`);
      }
      record.state = "selfRejected"; record.reasons = ["body mismatch"]; await this.save(journal); return;
    }
    record.body = decoded.body; record.bodyHash = bodyHash(decoded.body);
    const verdictsFrom = await this.deps.mirror.topicHeadSequence(this.config.topics.verdicts);
    await this.deps.ledger.publishProposal(proposalEnvelopeJson({ v: 1, pitchId: record.pitchId, scheduleId: record.scheduleId!, bodyHash: record.bodyHash, requestSeq: record.requestSeq }));
    record.state = "published"; record.verdictsFrom = verdictsFrom; await this.save(journal);
  }

  private async resolvePublished(journal: ProposerJournal, record: ProposalRecord, nowSec: bigint): Promise<void> {
    const schedule = await this.deps.mirror.getSchedule(record.scheduleId!);
    if (schedule === null) return;
    if (schedule.executedTimestamp !== null) {
      const result = await this.deps.mirror.scheduledInnerResult(record.transactionId!);
      if (result !== null) { recordScheduledOutcome(record, result); await this.save(journal); }
      return;
    }
    if (schedule.deleted) { record.state = "rejected"; await this.save(journal); return; }
    if (record.expirationSec !== undefined && nowSec > record.expirationSec + 30n) { record.state = "expired"; await this.save(journal); return; }
    const messages = await this.deps.mirror.topicMessagesAfter(this.config.topics.verdicts, record.verdictsFrom ?? 0);
    const verdicts: { member: string; scheduleId: string; bodyHash: string; vote: "yes" | "no" }[] = [];
    for (const message of messages) {
      journal.verdictCursor = Math.max(journal.verdictCursor, message.sequenceNumber);
      if (message.chunkTotal !== 1) continue;
      const parsed = decodeMessage(message.messageBase64);
      if (!validVerdict(parsed)) { this.log(`ignored invalid verdict ${message.sequenceNumber}`); continue; }
      const member = this.deps.committee.find((candidate) => candidate.label === parsed.payload.agent);
      const payloadJson = canonicalJson(parsed.payload);
      if (member === undefined || !this.deps.verifier.verify(member.hederaPubkey, payloadJson, parsed.sig)) { this.log(`ignored unverifiable verdict ${message.sequenceNumber}`); continue; }
      verdicts.push({ member: parsed.payload.agent, scheduleId: parsed.payload.scheduleId, bodyHash: parsed.payload.bodyHash, vote: parsed.payload.vote });
    }
    const counted = tally(this.deps.committee.map((member) => member.label), verdicts, record.scheduleId!, record.bodyHash!);
    if (counted.outcome !== "rejected") { if (messages.length > 0) await this.save(journal); return; }
    const deletion = await this.deps.ledger.deleteSchedule(record.scheduleId!);
    if (deletion.status === "SCHEDULE_ALREADY_EXECUTED" || deletion.status === "SCHEDULE_ALREADY_DELETED") { await this.resolvePublished(journal, record, nowSec); return; }
    if (deletion.status !== "SUCCESS") throw new Error(`schedule delete ${deletion.status}`);
    record.state = "rejected"; record.reasons = [`yes:${counted.yes}`, `no:${counted.no}`]; await this.save(journal);
  }

  private async openNext(journal: ProposerJournal): Promise<void> {
    const tickNowMs = this.deps.clock.nowMs(); const tickNowSec = BigInt(Math.floor(tickNowMs / 1000)); let changed = false;
    for (let tried = 0; tried < 200; tried += 1) {
      const sequence = journal.requestCursor + 1;
      let message;
      try { message = await this.deps.mirror.topicMessage(this.config.topics.requests, sequence); }
      catch (error: unknown) {
        if (error instanceof Error && error.message.startsWith("mirror topic")) { this.skip(journal, sequence, "malformed"); changed = true; continue; }
        throw error;
      }
      if (message === null) { if (changed) await this.save(journal); return; }
      const raw = decodeMessage(message.messageBase64);
      const parsed = raw === null ? null : parsePitch(raw);
      if (message.chunkTotal !== 1) { this.skip(journal, sequence, "chunked"); changed = true; continue; }
      if (parsed === null) { this.skip(journal, sequence, "malformed"); changed = true; continue; }
      const timestamp = sec(message.consensusTimestamp);
      if (timestamp === null || tickNowSec - timestamp > BigInt(this.config.maxRequestAgeSec)) { this.skip(journal, sequence, "stale"); changed = true; continue; }
      if (journal.proposals.some((proposal) => proposal.pitchId === parsed.pitchId)) { this.skip(journal, sequence, "duplicate pitchId"); changed = true; continue; }
      if (parsed.amountTinybar < this.config.minPitchTinybar) { this.skip(journal, sequence, "below minimum"); changed = true; continue; }
      if (parsed.amountTinybar > this.config.policy.perPitchCapTinybar) { this.skip(journal, sequence, "per-pitch cap"); changed = true; continue; }
      if (!this.config.extraAllowedPayers.includes(message.payerAccountId) && !journal.sponsoredPayers.includes(message.payerAccountId)) {
        if (!await this.deps.mirror.payerWasCreatedBy(message.payerAccountId, this.config.proposerAccountId)) { this.skip(journal, sequence, "unsponsored payer"); changed = true; continue; }
        journal.sponsoredPayers.push(message.payerAccountId); changed = true;
      }
      const since = tickNowMs - 86_400_000;
      if (journal.proposals.filter((proposal) => proposal.createdAtMs >= since).length >= this.config.maxSchedulesPerDay) { this.skip(journal, sequence, "schedule budget"); changed = true; continue; }
      if (journal.proposals.filter((proposal) => proposal.requestPayer === message.payerAccountId && proposal.createdAtMs >= since).length >= this.config.maxProposalsPerPayerPerDay) { this.skip(journal, sequence, "payer budget"); changed = true; continue; }
      const open = await this.deps.mirror.listOpenTreasurySchedules(this.config.treasuryId, this.config.proposerAccountId, tickNowSec);
      if (open.length !== 0) { if (changed) await this.save(journal); return; }
      const [quote, executed, peg, balance] = await Promise.all([
        this.deps.dex.quoteHbarToToken(parsed.amountTinybar, parsed.target),
        this.deps.mirror.treasuryOutflowLast24hTinybar(this.config.treasuryId, tickNowSec),
        parsed.target === "USDC" ? this.deps.market.readPeg() : Promise.resolve(null),
        this.deps.mirror.treasuryBalanceTinybar(this.config.treasuryId),
      ]);
      const nowMs = this.deps.clock.nowMs(); const nowSec = BigInt(Math.floor(nowMs / 1000));
      const amountOutMin = proposerMinOut(quote.amountOut, this.config.proposerSlippageBps);
      const expirationSec = nowSec + BigInt(this.config.scheduleLifetimeSec); const deadlineSec = expirationSec + 60n;
      const calldata = this.deps.ledger.buildSwapCalldata({ amountOutMin, path: [this.config.policy.whbarEvmAddress, this.config.policy.tokenEvmAddress[parsed.target]], recipient: this.config.policy.treasuryEvmAddress, deadlineSec });
      const body: ScheduledSwapBody = { scheduleId: "pending", payerAccountId: this.config.treasuryId, contractEvmAddress: this.config.policy.routerEvmAddress, functionSelector: this.config.policy.swapSelector, path: [this.config.policy.whbarEvmAddress, this.config.policy.tokenEvmAddress[parsed.target]], recipientEvmAddress: this.config.policy.treasuryEvmAddress, payableTinybar: parsed.amountTinybar, maxTransactionFeeTinybar: this.config.innerMaxFeeTinybar, amountOutMin, deadlineSec, gas: this.config.gas, scheduleMemo: parsed.pitchId, expirationSec, waitForExpiry: false, strictDecode: true };
      const outstanding = journal.proposals.filter((proposal) => (proposal.state === "published" || proposal.state === "executed" || proposal.state === "swapFailed" || proposal.state === "rejected") && proposal.body !== undefined && proposal.body.expirationSec + 60n >= nowSec).reduce((total, proposal) => total + proposal.body!.payableTinybar, 0n);
      const check = evaluatePolicy({ pitch: { pitchId: parsed.pitchId, action: { kind: "swap", to: parsed.target, amountTinybar: parsed.amountTinybar }, thesis: "request evidence" }, body, envelopeBodyHash: bodyHash(body), quote, peg, executedLast24hTinybar: executed, ownOutstandingSignedTinybar: outstanding, otherOpenSchedules: 0, priorDecisions: [], nowMs, config: this.config.policy });
      if (!check.ok) {
        if (check.violations.every((violation) => violation.code === "DAILY_CAP") && executed + parsed.amountTinybar <= this.config.policy.dailyCapTinybar) { if (changed) await this.save(journal); return; }
        this.skip(journal, sequence, check.violations.map((violation) => violation.code).join(",")); changed = true; continue;
      }
      if (balance < parsed.amountTinybar + 100_000_000n) { this.skip(journal, sequence, "treasury balance"); changed = true; continue; }
      const simulation = await this.deps.mirror.simulateContractCall({ from: this.config.policy.treasuryEvmAddress, to: this.config.policy.routerEvmAddress, valueTinybar: parsed.amountTinybar, data: calldata });
      if (!simulation.ok) { this.skip(journal, sequence, "simulation revert"); changed = true; continue; }
      const transactionId = this.deps.ledger.newTransactionId();
      const record: ProposalRecord = { pitchId: parsed.pitchId, requestSeq: sequence, requestPayer: message.payerAccountId, amountTinybar: parsed.amountTinybar, target: parsed.target, createdAtMs: nowMs, validStartSec: transactionStart(transactionId, nowSec), transactionId, expirationSec, body, state: "creating" };
      journal.requestCursor = sequence; journal.proposals.push(record); await this.save(journal);
      const created = await this.deps.ledger.createSwapSchedule(transactionId, { payerAccountId: this.config.treasuryId, scheduleMemo: parsed.pitchId, expirationSec, gas: this.config.gas, payableTinybar: parsed.amountTinybar, maxTransactionFeeTinybar: this.config.innerMaxFeeTinybar, calldata });
      record.scheduleId = created.scheduleId; record.body = { ...body, scheduleId: created.scheduleId }; record.state = "created"; await this.save(journal);
      return;
    }
    if (changed) await this.save(journal);
  }
}
