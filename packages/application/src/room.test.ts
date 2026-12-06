import { describe, expect, it } from "vitest";
import { canonicalJson } from "@three-keys/domain";
import type { MirrorSchedule, TopicMessage } from "./ports.js";
import { RoomIndexer } from "./room.js";
import { committeeMembers, fakeMirror, fakeSignature, fakeVerifier, topicMessage } from "./webTestKit.js";

const NOW = 2_000_000_000_000; const SEC = NOW / 1000;
const topics = { requests: "r", proposals: "p", verdicts: "v" };
const limits = { maxSchedulesPerHour: 8, maxSchedulesPerDay: 30, maxProposalsPerPayerPerDay: 3, dailyCapTinybar: 2_000_000_000n, minPitchTinybar: 100_000_000n, maxPitchTinybar: 200_000_000n, maxRequestAgeSec: 300 };
/** First millisecond past the default schedule's hold (expiry SEC + 300, held through second SEC + 360). */
const HOLD_OVER = (SEC + 361) * 1000;
const ts = (agoSec: number) => `${SEC - agoSec}.000000001`;
const pitchBody = (pitchId: string, thesis = "because") => ({ pitchId, action: { kind: "swap", to: "USDC", amountTinybar: "100000000" }, thesis });
const proposalBody = (pitchId: string, scheduleId: string, requestSeq: number, bodyHash = "hash-1") => ({ v: 1, pitchId, scheduleId, bodyHash, requestSeq });
function verdict(seq: number, agent: string, vote: "yes" | "no", scheduleId = "0.0.900", bodyHash = "hash-1", signer = agent): TopicMessage {
  const payload = { v: 1, agent, pitchId: "pitch-aaaaaaaa", scheduleId, bodyHash, vote, reasons: ["r"], atMs: 1 };
  return topicMessage(seq, { payload, sig: fakeSignature(committeeMembers.find((member) => member.label === signer)!.hederaPubkey, canonicalJson(payload)) }, { consensusTimestamp: ts(20) });
}
const schedule = (over: Partial<MirrorSchedule> = {}): MirrorSchedule => ({ scheduleId: "0.0.900", payerAccountId: "0.0.50", creatorAccountId: "0.0.60", memo: "pitch-aaaaaaaa", expirationSec: BigInt(SEC + 300), waitForExpiry: false, executedTimestamp: null, deleted: false, signaturePublicKeyPrefixes: [], transactionBodyBase64: "x", ...over });

function world() {
  const log: Record<string, TopicMessage[]> = { r: [], p: [], v: [] }; const schedules = new Map<string, MirrorSchedule>(); const pages: Array<{ topic: string; after: number }> = [];
  let inner: string | null = null; let failPage: { topic: string; after: number } | null = null; const clock = { value: NOW };
  let scheduleError: unknown = null; const logged: Array<{ scheduleId: string; cause: unknown }> = [];
  const mirror = fakeMirror({
    topicHeadSequence: async (topic: string) => log[topic]!.at(-1)?.sequenceNumber ?? 0,
    topicMessagesPage: async (topic: string, after: number, limit: number) => { pages.push({ topic, after }); if (failPage !== null && failPage.topic === topic && failPage.after === after) { failPage = null; throw new Error("mirror hiccup"); } return log[topic]!.filter((message) => message.sequenceNumber > after).slice(0, limit); },
    topicMessage: async (topic: string, seq: number) => log[topic]!.find((message) => message.sequenceNumber === seq) ?? null,
    getSchedule: async (id: string) => { if (scheduleError !== null) throw scheduleError; return schedules.get(id) ?? null; },
  } as never);
  const indexer = new RoomIndexer({ mirror, outcomes: { scheduledInnerResultAt: async () => inner }, verifier: fakeVerifier, committee: () => committeeMembers, topics: () => topics, treasuryAccountId: () => "0.0.999", treasuryDebits: async () => [], nowMs: () => clock.value, maxRequestAgeSec: 300, limits, log: (scheduleId, cause) => { logged.push({ scheduleId, cause }); } });
  return { log, schedules, indexer, mirror, pages, clock, logged, setInner: (value: string | null) => { inner = value; }, failNext: (topic: string, after: number) => { failPage = { topic, after }; }, failSchedules: (cause: unknown) => { scheduleError = cause; } };
}
/** One request (seq 1), its proposal (seq 1) and the schedule: the common starting point. */
async function proposedWorld() {
  const w = world(); w.log.r!.push(topicMessage(1, pitchBody("pitch-aaaaaaaa"), { consensusTimestamp: ts(60), payerAccountId: "0.0.777" }));
  w.log.p!.push(topicMessage(1, proposalBody("pitch-aaaaaaaa", "0.0.900", 1), { consensusTimestamp: ts(50) })); w.schedules.set("0.0.900", schedule());
  await w.indexer.tick(); return w;
}

describe("RoomIndexer binding", () => {
  it("binds a proposal to the request at its requestSeq, not to the visitor-chosen pitchId", async () => {
    const w = world();
    w.log.r!.push(topicMessage(1, pitchBody("pitch-aaaaaaaa", "first writer"), { payerAccountId: "0.0.111", consensusTimestamp: ts(90) }), topicMessage(2, pitchBody("pitch-aaaaaaaa", "second writer"), { payerAccountId: "0.0.222", consensusTimestamp: ts(80) }));
    w.log.p!.push(topicMessage(1, proposalBody("pitch-aaaaaaaa", "0.0.900", 2), { consensusTimestamp: ts(50) })); w.schedules.set("0.0.900", schedule());
    await w.indexer.tick();
    expect(w.indexer.pitch("pitch-aaaaaaaa")).toMatchObject({ requestSeq: 2, payer: "0.0.222", thesis: "second writer", proposed: true });
  });
  it("drops a proposal whose pitchId does not match the request at that sequence", async () => {
    const w = world(); w.log.r!.push(topicMessage(1, pitchBody("pitch-aaaaaaaa"), { consensusTimestamp: ts(60) }));
    w.log.p!.push(topicMessage(1, proposalBody("pitch-bbbbbbbb", "0.0.900", 1), { consensusTimestamp: ts(50) })); w.schedules.set("0.0.900", schedule());
    await w.indexer.tick(); expect(w.indexer.snapshot().pitches).toEqual([]);
  });
  it("fetches a request older than the 300-message backfill window by its sequence number", async () => {
    const w = world(); w.log.r!.push(topicMessage(1, pitchBody("pitch-aaaaaaaa"), { consensusTimestamp: ts(200) }));
    for (let seq = 2; seq <= 400; seq += 1) w.log.r!.push(topicMessage(seq, { not: "a pitch" }));
    w.log.p!.push(topicMessage(1, proposalBody("pitch-aaaaaaaa", "0.0.900", 1), { consensusTimestamp: ts(50) })); w.schedules.set("0.0.900", schedule());
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")).toMatchObject({ requestSeq: 1, proposed: true });
  });
  it("ignores chunked and unparsable request messages", async () => {
    const w = world(); w.log.r!.push(topicMessage(1, pitchBody("pitch-aaaaaaaa"), { chunkTotal: 2 }), topicMessage(2, { pitchId: "x" }));
    await w.indexer.tick(); expect(w.indexer.snapshot().requests).toBe(0);
  });
});

describe("RoomIndexer cursors", () => {
  it("starts requests and verdicts 300 behind the head and proposals from the beginning", async () => {
    const w = world(); for (let seq = 1; seq <= 1000; seq += 1) { w.log.r!.push(topicMessage(seq, { n: seq })); w.log.v!.push(topicMessage(seq, { n: seq })); }
    w.log.p!.push(topicMessage(1, { n: 1 }));
    await w.indexer.tick();
    expect(w.pages.find((page) => page.topic === "r")!.after).toBe(700); expect(w.pages.find((page) => page.topic === "v")!.after).toBe(700); expect(w.pages.find((page) => page.topic === "p")!.after).toBe(0);
  });
  it("reads at most five pages of 100 per topic in one tick and resumes on the next", async () => {
    const w = world(); for (let seq = 1; seq <= 700; seq += 1) w.log.p!.push(topicMessage(seq, { n: seq }));
    await w.indexer.tick(); expect(w.pages.filter((page) => page.topic === "p")).toHaveLength(5);
    await w.indexer.tick(); expect(w.pages.filter((page) => page.topic === "p").map((page) => page.after)).toEqual([0, 100, 200, 300, 400, 500, 600, 700]);
  });
  it("keeps the progress of earlier pages when a later page fails", async () => {
    const w = world(); for (let seq = 1; seq <= 250; seq += 1) w.log.p!.push(topicMessage(seq, { n: seq }));
    w.failNext("p", 100); await expect(w.indexer.tick()).rejects.toThrow("hiccup");
    await w.indexer.tick(); expect(w.pages.filter((page) => page.topic === "p").map((page) => page.after)).toEqual([0, 100, 100, 200]);
  });
  it("records the poll time only after a full successful tick", async () => {
    const w = world(); expect(w.indexer.polledAt()).toBeNull(); await w.indexer.tick(); expect(w.indexer.polledAt()).toBe(NOW);
  });
});

describe("RoomIndexer verdicts", () => {
  it("counts a verdict only when the named agent's own key signed it", async () => {
    const w = await proposedWorld(); w.log.v!.push(verdict(1, "gpt", "yes", "0.0.900", "hash-1", "claude"), verdict(2, "claude", "yes"));
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")!.verdicts.map((item) => item.agent)).toEqual(["claude"]);
  });
  it("keeps each verdict's consensus timestamp, which is how HashScan addresses that message", async () => {
    const w = await proposedWorld(); w.log.v!.push(verdict(2, "claude", "yes"));
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")!.verdicts.map((item) => item.consensusTimestamp)).toEqual([ts(20)]);
  });
  it("ignores a verdict whose body hash is not the proposed schedule's", async () => {
    const w = await proposedWorld(); w.log.v!.push(verdict(1, "claude", "no", "0.0.900", "other-hash"), verdict(2, "gpt", "no", "0.0.900", "other-hash"));
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")).toMatchObject({ verdicts: [], state: "deliberating" });
  });
  it("shows a verdict that arrived before its proposal once the proposal is read", async () => {
    const w = world(); w.log.r!.push(topicMessage(1, pitchBody("pitch-aaaaaaaa"), { consensusTimestamp: ts(60) })); w.log.v!.push(verdict(1, "claude", "yes")); w.schedules.set("0.0.900", schedule());
    await w.indexer.tick(); w.log.p!.push(topicMessage(1, proposalBody("pitch-aaaaaaaa", "0.0.900", 1), { consensusTimestamp: ts(50) })); await w.indexer.tick();
    expect(w.indexer.pitch("pitch-aaaaaaaa")!.verdicts).toHaveLength(1);
  });
  it("turns two valid no verdicts into rejecting, not rejected, while the schedule is not deleted", async () => {
    const w = await proposedWorld(); w.log.v!.push(verdict(1, "claude", "no"), verdict(2, "gpt", "no"));
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")!.state).toBe("rejecting"); expect(w.indexer.snapshot()).toMatchObject({ rejected: 0, open: { scheduleId: "0.0.900" } });
  });
  it("keeps a rejected pitch's amount counted until its expiry + 60 s, as the proposer holds it, not only until the deletion", async () => {
    const w = await proposedWorld(); w.log.v!.push(verdict(1, "claude", "no"), verdict(2, "gpt", "no")); await w.indexer.tick();
    expect(w.indexer.pitch("pitch-aaaaaaaa")!.state).toBe("rejecting"); expect(w.indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("100000000");
    w.schedules.set("0.0.900", schedule({ deleted: true })); await w.indexer.tick();
    expect(w.indexer.pitch("pitch-aaaaaaaa")!.state).toBe("rejected"); expect(w.indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("100000000");
    w.clock.value = HOLD_OVER - 1; expect(w.indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("100000000");
    w.clock.value = HOLD_OVER; expect(w.indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("0");
  });
  it("holds an expired pitch's amount by the shared reservation rule, not by its display state: counted at expiry + 60 s, gone at + 61", async () => {
    const w = await proposedWorld(); const E = SEC + 300;
    w.clock.value = (E + 11) * 1000; await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")!.state).toBe("expired");
    w.clock.value = (E + 60) * 1000; expect(w.indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("100000000");
    w.clock.value = (E + 61) * 1000; expect(w.indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("0");
  });
  it("keeps polling a rejecting pitch and settles it as rejected once the schedule is deleted", async () => {
    const w = await proposedWorld(); w.log.v!.push(verdict(1, "claude", "no"), verdict(2, "gpt", "no")); await w.indexer.tick();
    w.schedules.set("0.0.900", schedule({ deleted: true })); await w.indexer.tick();
    expect(w.indexer.pitch("pitch-aaaaaaaa")!.state).toBe("rejected"); expect(w.indexer.snapshot()).toMatchObject({ rejected: 1, open: null });
  });
  it("follows a rejecting pitch whose schedule executed anyway into the executed branch", async () => {
    const w = await proposedWorld(); w.log.v!.push(verdict(1, "claude", "no"), verdict(2, "gpt", "no")); await w.indexer.tick();
    w.schedules.set("0.0.900", schedule({ executedTimestamp: `${SEC}.5` })); w.setInner("SUCCESS"); await w.indexer.tick();
    expect(w.indexer.pitch("pitch-aaaaaaaa")).toMatchObject({ state: "executed", outcome: "SUCCESS" });
  });
  it("keeps deliberating on one yes and one no", async () => {
    const w = await proposedWorld(); w.log.v!.push(verdict(1, "claude", "yes"), verdict(2, "gpt", "no"));
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")!.state).toBe("deliberating");
  });
  it("reports the treasury cap spent as the mirror node's 24h treasury debits, the figure the policy uses", async () => {
    const w = world(); const asked: string[] = [];
    const indexer = new RoomIndexer({ mirror: w.mirror, outcomes: { scheduledInnerResultAt: async () => null }, verifier: fakeVerifier, committee: () => committeeMembers, topics: () => topics, treasuryAccountId: () => "0.0.999", treasuryDebits: async (id) => { asked.push(id); return [{ atSec: NOW / 1000 - 60, tinybar: 1_581_000_000n }]; }, nowMs: () => NOW, maxRequestAgeSec: 300, limits });
    await indexer.tick();
    expect(asked).toEqual(["0.0.999"]); expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("1581000000");
  });
  it("never understates the treasury spend: a lagging debit read keeps an executed swap counted, a failed read fails the tick", async () => {
    const w = await proposedWorld(); let fail = false; let debits: { atSec: number; tinybar: bigint }[] = [];
    const indexer = new RoomIndexer({ mirror: w.mirror, outcomes: { scheduledInnerResultAt: async () => "SUCCESS" }, verifier: fakeVerifier, committee: () => committeeMembers, topics: () => topics, treasuryAccountId: () => "0.0.999", treasuryDebits: async () => { if (fail) throw new Error("mirror 503"); return debits; }, nowMs: () => w.clock.value, maxRequestAgeSec: 300, limits });
    await indexer.tick(); const open = BigInt(indexer.snapshot().limits.treasurySpentTodayTinybar);
    expect(open).toBeGreaterThan(0n);
    // the schedule is executed but the debit list has not caught up: the swap stays counted
    // past the hold (expiry + 60 s), so only the lag guard can keep the swap counted
    w.schedules.set("0.0.900", schedule({ executedTimestamp: `${SEC - 30}.0` })); w.clock.value = HOLD_OVER; await indexer.tick();
    expect(indexer.pitch("pitch-aaaaaaaa")!.state).toBe("executed");
    expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe(open.toString());
    // the debit (swap plus fee) arrives: it replaces the open value, counted once
    debits = [{ atSec: SEC - 30, tinybar: open + 20_000_000n }]; w.clock.value = HOLD_OVER + 3_000; await indexer.tick();
    expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe((open + 20_000_000n).toString());
    fail = true; w.clock.value = HOLD_OVER + 6_000;
    await expect(indexer.tick()).rejects.toThrow("mirror 503");
    expect(indexer.polledAt()).toBe(HOLD_OVER + 3_000);
    // the failed read keeps the last debit list: the published figure does not drop to the open sum alone
    expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe((open + 20_000_000n).toString());
  });
  /** An indexer whose debit list the test controls, with the inner result of every executed schedule fixed. */
  async function debitWorld(inner: string) {
    const w = await proposedWorld(); const state = { debits: [] as { atSec: number; tinybar: bigint }[] };
    const indexer = new RoomIndexer({ mirror: w.mirror, outcomes: { scheduledInnerResultAt: async () => inner }, verifier: fakeVerifier, committee: () => committeeMembers, topics: () => topics, treasuryAccountId: () => "0.0.999", treasuryDebits: async () => state.debits, nowMs: () => w.clock.value, maxRequestAgeSec: 300, limits });
    await indexer.tick(); return { w, indexer, state };
  }
  it("keeps a failed swap counted until its expiry + 60 s and not after: its fee never reaches the success-only debit list", async () => {
    const { w, indexer } = await debitWorld("CONTRACT_REVERT_EXECUTED");
    w.schedules.set("0.0.900", schedule({ executedTimestamp: `${SEC - 30}.0` })); w.clock.value = NOW + 3_000; await indexer.tick();
    expect(indexer.pitch("pitch-aaaaaaaa")!.state).toBe("swapFailed");
    expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("100000000");
    w.clock.value = HOLD_OVER - 1; expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("100000000");
    w.clock.value = HOLD_OVER; expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("0");
  });
  it("keeps an executed swap's value on top of its debit until its expiry + 60 s, as the proposer counts it", async () => {
    const { w, indexer, state } = await debitWorld("SUCCESS");
    state.debits = [{ atSec: SEC - 30, tinybar: 120_000_000n }];
    w.schedules.set("0.0.900", schedule({ executedTimestamp: `${SEC - 30}.0` })); w.clock.value = NOW + 3_000; await indexer.tick();
    expect(indexer.pitch("pitch-aaaaaaaa")!.state).toBe("executed");
    expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("220000000");
    w.clock.value = HOLD_OVER - 1; expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("220000000");
    w.clock.value = HOLD_OVER; expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("120000000");
  });
  it("reads the execution second from the timestamp text, so S.999999999 is second S and its debit at S releases the swap", async () => {
    const { w, indexer, state } = await debitWorld("SUCCESS");
    state.debits = [{ atSec: SEC - 30, tinybar: 120_000_000n }];
    // past the hold, so the debit at S is all that releases the swap
    w.schedules.set("0.0.900", schedule({ executedTimestamp: `${SEC - 30}.999999999` })); w.clock.value = HOLD_OVER; await indexer.tick();
    expect(indexer.pitch("pitch-aaaaaaaa")!.state).toBe("executed");
    expect(indexer.snapshot().limits.treasurySpentTodayTinybar).toBe("120000000");
  });
  it("counts committee signatures by the committee's key prefixes, not by fee payers", async () => {
    const w = await proposedWorld(); const [claude, gpt] = committeeMembers as [typeof committeeMembers[0], typeof committeeMembers[0]];
    w.schedules.set("0.0.900", schedule({ signaturePublicKeyPrefixes: [claude.hederaPubkey.slice(0, 12), "aabbccddeeff", "0.0.60"] }));
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")!.signatures).toBe(1);
    w.schedules.set("0.0.900", schedule({ signaturePublicKeyPrefixes: [claude.hederaPubkey.slice(0, 12), gpt.hederaPubkey.slice(0, 12)] }));
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")!.signatures).toBe(2);
  });
});

describe("RoomIndexer states", () => {
  it("keeps the last state when a schedule read fails and reports that schedule with its error once", async () => {
    const w = await proposedWorld(); const cause = new Error("mirror 503");
    w.failSchedules(cause); await w.indexer.tick();
    expect(w.indexer.pitch("pitch-aaaaaaaa")).toMatchObject({ state: "deliberating", expirationSec: SEC + 300 });
    expect(w.logged).toEqual([{ scheduleId: "0.0.900", cause }]);
  });
  it("is deliberating while the schedule is open and not expired", async () => {
    const w = await proposedWorld(); expect(w.indexer.pitch("pitch-aaaaaaaa")).toMatchObject({ state: "deliberating", expirationSec: SEC + 300 });
    expect(w.indexer.snapshot().open).toEqual({ pitchId: "pitch-aaaaaaaa", scheduleId: "0.0.900", expirationSec: SEC + 300 });
  });
  it("is settling while the executed schedule's inner result is not readable yet", async () => {
    const w = await proposedWorld(); w.schedules.set("0.0.900", schedule({ executedTimestamp: `${SEC}.5` })); w.setInner(null);
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")!.state).toBe("settling");
  });
  it("is executed only when the inner CONTRACTCALL is SUCCESS", async () => {
    const w = await proposedWorld(); w.schedules.set("0.0.900", schedule({ executedTimestamp: `${SEC}.5` })); w.setInner("SUCCESS");
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")).toMatchObject({ state: "executed", outcome: "SUCCESS" });
    expect(w.indexer.snapshot()).toMatchObject({ executed: 1, open: null });
  });
  it("is swapFailed when the executed schedule's inner call failed", async () => {
    const w = await proposedWorld(); w.schedules.set("0.0.900", schedule({ executedTimestamp: `${SEC}.5` })); w.setInner("CONTRACT_REVERT_EXECUTED");
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")).toMatchObject({ state: "swapFailed", outcome: "CONTRACT_REVERT_EXECUTED" }); expect(w.indexer.snapshot().executed).toBe(0);
  });
  it("is rejected when the proposer deleted the schedule", async () => {
    const w = await proposedWorld(); w.schedules.set("0.0.900", schedule({ deleted: true }));
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")!.state).toBe("rejected"); expect(w.indexer.snapshot().rejected).toBe(1);
  });
  it("is expired once the schedule's expiry has passed", async () => {
    const w = await proposedWorld(); w.clock.value = NOW + 400_000;
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")!.state).toBe("expired");
  });
  it("stops polling the mirror for a finished pitch", async () => {
    const w = await proposedWorld(); w.schedules.set("0.0.900", schedule({ deleted: true })); await w.indexer.tick();
    let reads = 0; const original = w.mirror.getSchedule; w.mirror.getSchedule = async (id) => { reads += 1; return original(id); };
    await w.indexer.tick(); expect(reads).toBe(0);
  });
  it("shows a request nobody proposed as waiting, then as notProposed after the proposer's window plus a minute", async () => {
    const w = world(); w.log.r!.push(topicMessage(1, pitchBody("pitch-aaaaaaaa"), { consensusTimestamp: ts(10) }));
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")).toMatchObject({ state: "waiting", proposed: false });
    w.clock.value = NOW + 361_000; expect(w.indexer.pitch("pitch-aaaaaaaa")!.state).toBe("notProposed");
  });
  describe("why a skipped request was skipped", () => {
    /** Three requests of one payer proposed `proposedAgoSec` ago, then a fourth request from the same payer that nobody proposed. */
    async function fourthRequest(proposedAgoSec: number) {
      const w = world(); const payer = "0.0.777";
      for (const seq of [1, 2, 3]) {
        w.log.r!.push(topicMessage(seq, pitchBody(`pitch-payer000${seq}`), { consensusTimestamp: ts(proposedAgoSec + 60), payerAccountId: payer }));
        w.log.p!.push(topicMessage(seq, proposalBody(`pitch-payer000${seq}`, `0.0.90${seq}`, seq), { consensusTimestamp: ts(proposedAgoSec) }));
      }
      w.log.r!.push(topicMessage(4, pitchBody("pitch-payer0004"), { consensusTimestamp: ts(10), payerAccountId: payer }));
      await w.indexer.tick(); w.clock.value = NOW + 361_000; return w;
    }
    it("names the payer budget on a fourth request from a payer with three proposals in 24 h", async () => {
      const w = await fourthRequest(3_600); expect(w.indexer.pitch("pitch-payer0004")).toMatchObject({ state: "notProposed", skipReason: "payer budget" });
    });
    it("says other once the payer's three proposals are more than 24 h older than the request", async () => {
      const w = await fourthRequest(90_000); expect(w.indexer.pitch("pitch-payer0004")).toMatchObject({ state: "notProposed", skipReason: "other" });
    });
    it("gives no skip reason to a request still waiting or already proposed", async () => {
      const w = await fourthRequest(3_600); w.clock.value = NOW; expect(w.indexer.pitch("pitch-payer0004")!.skipReason).toBeUndefined(); expect(w.indexer.pitch("pitch-payer0001")!.skipReason).toBeUndefined();
    });
  });
  it("answers null for an unknown pitch", async () => { expect(world().indexer.pitch("pitch-zzzzzzzz")).toBeNull(); });
  it("prefers the latest proposed pitch when several share one pitchId", async () => {
    const w = world(); w.log.r!.push(topicMessage(1, pitchBody("pitch-aaaaaaaa", "old"), { consensusTimestamp: ts(300) }), topicMessage(2, pitchBody("pitch-aaaaaaaa", "new"), { consensusTimestamp: ts(100) }));
    w.log.p!.push(topicMessage(1, proposalBody("pitch-aaaaaaaa", "0.0.901", 1), { consensusTimestamp: ts(250) }), topicMessage(2, proposalBody("pitch-aaaaaaaa", "0.0.902", 2), { consensusTimestamp: ts(60) }));
    w.schedules.set("0.0.901", schedule({ scheduleId: "0.0.901", deleted: true })); w.schedules.set("0.0.902", schedule({ scheduleId: "0.0.902" }));
    await w.indexer.tick(); expect(w.indexer.pitch("pitch-aaaaaaaa")).toMatchObject({ scheduleId: "0.0.902", thesis: "new" });
  });
});

describe("RoomIndexer feed and counters", () => {
  it("lists only proposed pitches, so request spam cannot push them out of the feed", async () => {
    const w = await proposedWorld(); for (let seq = 2; seq <= 250; seq += 1) w.log.r!.push(topicMessage(seq, pitchBody(`pitch-spam${String(seq).padStart(4, "0")}`), { payerAccountId: `0.0.${1000 + seq}`, consensusTimestamp: ts(5) }));
    await w.indexer.tick(); const snapshot = w.indexer.snapshot();
    expect(snapshot.pitches.map((pitch) => pitch.pitchId)).toEqual(["pitch-aaaaaaaa"]); expect(snapshot.requests).toBe(100);
  });
  it("counts unique request payers and proposed schedules", async () => {
    const w = await proposedWorld(); w.log.r!.push(topicMessage(2, pitchBody("pitch-bbbbbbbb"), { payerAccountId: "0.0.777" }), topicMessage(3, pitchBody("pitch-cccccccc"), { payerAccountId: "0.0.778" }));
    await w.indexer.tick(); expect(w.indexer.snapshot()).toMatchObject({ uniquePayers: 2, schedules: 1 });
  });
  it("reports proposer limits with the moment the next hourly slot opens", async () => {
    const w = world(); const tight = new RoomIndexer({ mirror: w.mirror, outcomes: { scheduledInnerResultAt: async () => null }, verifier: fakeVerifier, committee: () => committeeMembers, topics: () => topics, treasuryAccountId: () => "0.0.999", treasuryDebits: async () => [], nowMs: () => NOW, maxRequestAgeSec: 300, limits: { ...limits, maxSchedulesPerHour: 1 } });
    w.log.r!.push(topicMessage(1, pitchBody("pitch-aaaaaaaa"), { consensusTimestamp: ts(1800) })); w.log.p!.push(topicMessage(1, proposalBody("pitch-aaaaaaaa", "0.0.900", 1), { consensusTimestamp: ts(1800) })); w.schedules.set("0.0.900", schedule({ deleted: true }));
    await tight.tick();
    expect(tight.snapshot().limits).toMatchObject({ schedulesLastHour: 1, maxSchedulesPerHour: 1, schedulesToday: 1, nextSlotAtMs: (SEC - 1800) * 1000 + 3_600_000 });
  });
});
