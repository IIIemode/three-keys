import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { RoomPitch, RoomSnapshot } from "@three-keys/application";
import type { CommitteeView } from "../views.js";
import { chipLabel, exampleForForm, pitchAttemptFor, committeeRole, feedLayout, filterPitches, formatDuration, formatHbar, isAutomaticReason, isFinal, newPoll, nextSlotText, parseLastVerdict, payerAllowance, pitchesLeftText, pitchNote, pitchTitle, pollFailed, pollIsStale, pollSucceeded, reasonText, relativeTime, roleBlurb, roomGate, skipDetail, thesisButtons, thesisExample, verdictSlots, votesText } from "./logic.js";

const NOW = 2_000_000_000_000;
const limits = { schedulesLastHour: 0, maxSchedulesPerHour: 8, schedulesToday: 0, maxSchedulesPerDay: 30, maxProposalsPerPayerPerDay: 3, treasurySpentTodayTinybar: "0", dailyCapTinybar: "2000000000", nextSlotAtMs: null, maxRequestAgeSec: 300 };
// Local-time moments around NOW, so the date checks hold in any time zone the tests run in.
const SAME_DAY = new Date(new Date(NOW).getFullYear(), new Date(NOW).getMonth(), new Date(NOW).getDate(), 23, 0).getTime();
const NEXT_DAY = new Date(new Date(NOW).getFullYear(), new Date(NOW).getMonth(), new Date(NOW).getDate() + 1, 1, 0).getTime();
const NEXT_DAY_DATE = new Date(NEXT_DAY).toLocaleDateString([], { month: "short", day: "numeric" });
const room = (over: Partial<RoomSnapshot> = {}): RoomSnapshot => ({ asOf: NOW, open: null, pitches: [], requests: 0, uniquePayers: 0, schedules: 0, executed: 0, rejected: 0, limits, ...over });
const committee = (over: Partial<CommitteeView> = {}): CommitteeView => ({ ready: true, reason: "ready", asOf: 1, treasury: null, peg: null, stress: null, limits, pitchRange: { minTinybar: "100000000", maxTinybar: "200000000" }, accountLimits: { perDay: 30, perHour: 6, perAddressPerDay: 3 }, ...over });

describe("roomGate", () => {
  it("lets a pitch through when nothing blocks it", () => { expect(roomGate(committee(), room(), NOW)).toBeNull(); });
  it("waits for the committee and the room to load", () => {
    expect(roomGate(null, null, NOW)).toContain("Connecting"); expect(roomGate(committee(), null, NOW)).toContain("Loading");
  });
  it("blocks while the committee does not match the treasury, naming the reason", () => {
    expect(roomGate(committee({ ready: false, reason: "ENS unavailable" }), room(), NOW)).toContain("ENS unavailable");
  });
  it("blocks while a schedule is open and counts the seconds to its expiry", () => {
    expect(roomGate(committee(), room({ open: { pitchId: "p", scheduleId: "s", expirationSec: NOW / 1000 + 42 } }), NOW)).toBe("One pitch at a time - wait 42 s.");
  });
  it("blocks on the hourly limit and names the next slot", () => {
    const message = roomGate(committee(), room({ limits: { ...limits, schedulesLastHour: 8, nextSlotAtMs: NOW + 600_000 } }), NOW);
    expect(message).toContain("hourly limit reached (8/8)"); expect(message).toContain("Next slot");
  });
  it("blocks on the daily schedule count", () => {
    expect(roomGate(committee(), room({ limits: { ...limits, schedulesToday: 30, nextSlotAtMs: NOW + 600_000 } }), NOW)).toContain("daily limit reached (30/30)");
  });
  it("blocks on the treasury's daily spending cap", () => {
    expect(roomGate(committee(), room({ limits: { ...limits, treasurySpentTodayTinybar: "1950000000", nextSlotAtMs: NOW + 600_000 } }), NOW)).toContain("spending cap");
  });
  it("does not block once the next slot is in the past", () => { expect(roomGate(committee(), room({ limits: { ...limits, nextSlotAtMs: NOW - 1 } }), NOW)).toBeNull(); });
});

describe("nextSlotText", () => {
  it("says open now only when no limit names a slot", () => { expect(nextSlotText(limits, NOW)).toBe("open now"); });
  it("states a known slot as a lower bound and the queue wait from the proposer's request age, never as a promise", () => {
    const text = nextSlotText({ ...limits, schedulesLastHour: 8, nextSlotAtMs: NOW + 600_000, maxRequestAgeSec: 600 }, NOW);
    expect(text).toMatch(/^not before .+ - a pitch sent earlier waits in the queue and is dropped after 10 min if the limit still holds$/);
  });
  it("says a pitch sent before the slot is skipped whenever the daily schedule count is full, the hourly limit full or not", () => {
    for (const schedulesLastHour of [0, 8]) expect(nextSlotText({ ...limits, schedulesLastHour, schedulesToday: 30, nextSlotAtMs: NOW + 600_000 }, NOW)).toMatch(/^not before .+ - a pitch sent earlier is skipped$/);
  });
  it("dates a bound that falls on another calendar day, and gives only the time on the same day", () => {
    const today = new Date(NOW); const sameDay = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 0).getTime();
    const nextDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, 1, 0).getTime();
    expect(nextSlotText({ ...limits, nextSlotAtMs: sameDay }, NOW)).toMatch(/^not before \d{1,2}:\d{2}( [AP]M)? - /);
    expect(nextSlotText({ ...limits, nextSlotAtMs: nextDay }, NOW)).toContain(new Date(nextDay).toLocaleDateString([], { month: "short", day: "numeric" }));
  });
});

describe("text helpers", () => {
  it("recognizes fixed refusal codes and leaves opinions alone", () => {
    for (const code of ["LLM", "READ_FAILED", "REQUEST", "RETRY", "PEG_GUARD", "POLICY:DAILY_CAP"]) expect(isAutomaticReason(code), code).toBe(true);
    for (const text of ["too risky", "Peg looks fine.", "yes", "a"]) expect(isAutomaticReason(text), text).toBe(false);
    expect(reasonText("READ_FAILED")).toBe("automatic refusal: READ_FAILED"); expect(reasonText("too risky")).toBe("too risky");
  });
  it("formats durations and amounts", () => {
    expect(formatDuration(0)).toBe("0:00"); expect(formatDuration(-5)).toBe("0:00"); expect(formatDuration(432)).toBe("7:12"); expect(formatHbar("150000000")).toBe("1.5"); expect(formatHbar("200000000")).toBe("2");
  });
  it("matches verdicts to committee members in committee order", () => {
    const members = ["claude", "gpt", "gemini"].map((label) => ({ label }) as never); const verdicts = [{ agent: "gemini" }, { agent: "claude" }] as never;
    expect(verdictSlots(members, verdicts).map((slot) => slot.verdict === null ? null : (slot.verdict as { agent: string }).agent)).toEqual(["claude", null, "gemini"]);
  });
  it("treats executed, swapFailed, rejected, expired and notProposed as final", () => {
    expect(["executed", "swapFailed", "rejected", "expired", "notProposed"].every((state) => isFinal(state as never))).toBe(true); expect(["waiting", "deliberating", "settling", "rejecting"].some((state) => isFinal(state as never))).toBe(false);
  });
});

describe("lastVerdictText", () => {
  it("turns the JSON ENS record into a sentence and leaves other text alone", async () => {
    const { lastVerdictText } = await import("./logic.js");
    expect(lastVerdictText('{"atMs":1796353953496,"pitchId":"pitch-a177fe3f142a42dc98339873b57fac5d","scheduleId":"0.0.1","v":1,"vote":"no"}')).toMatch(/^No on pitch-a177fe3f142a…/);
    expect(lastVerdictText("yes: pitch-1")).toBe("yes: pitch-1"); expect(lastVerdictText("{broken")).toBe("{broken");
  });
});

describe("poll freshness", () => {
  const poll = newPoll(5_000, NOW);
  it("is not stale before the first answer is overdue, and fresh right after one", () => {
    expect(pollIsStale(poll, NOW)).toBe(false); expect(pollIsStale(pollSucceeded(poll, NOW), NOW + 1_000)).toBe(false);
  });
  it("is stale once the first attempt has gone three intervals without any answer, and not at exactly three", () => {
    expect(pollIsStale(poll, NOW + 15_000)).toBe(false); expect(pollIsStale(poll, NOW + 15_001)).toBe(true);
  });
  it("is stale once the last good answer is older than three intervals, and not at exactly three", () => {
    const ok = pollSucceeded(poll, NOW); expect(pollIsStale(ok, NOW + 15_000)).toBe(false); expect(pollIsStale(ok, NOW + 15_001)).toBe(true);
  });
  it("is stale as soon as the latest request failed, even with a fresh older answer", () => {
    expect(pollIsStale(pollFailed(pollSucceeded(poll, NOW), "offline"), NOW + 100)).toBe(true); expect(pollIsStale(pollFailed(poll, "offline"), NOW)).toBe(true);
  });
  it("recovers with the next good answer", () => {
    expect(pollIsStale(pollSucceeded(pollFailed(pollSucceeded(poll, NOW), "offline"), NOW + 6_000), NOW + 6_000)).toBe(false);
  });
});

const pitch = (over: Partial<RoomPitch> = {}): RoomPitch => ({ pitchId: "pitch-aaaaaaaa", requestSeq: 1, payer: "0.0.7", thesis: "t", amountTinybar: "100000000", target: "USDC", requestedAtSec: NOW / 1000 - 100, proposed: true, state: "executed", verdicts: [], signatures: 2, createdAtSec: NOW / 1000 - 90, ...over });
const HOUR = 3_600_000;

describe("committee role", () => {
  it("is read from the first sentence of the ENS agent-context, in sentence case", () => {
    expect(committeeRole("You are the committee's risk officer. Preserve capital first.")).toBe("Risk officer");
    expect(committeeRole("You are the committee\u2019s growth investor. Seek bounded upside.")).toBe("Growth investor");
    expect(committeeRole("You are the committee's contrarian quant. Consider the data.")).toBe("Contrarian quant");
    expect(committeeRole("You are the committee's contrarian quant: you stress-test the pitch's reasoning.")).toBe("Contrarian quant");
  });
  it("is found, with its card line, in every runtime prompt the committee ships, so a persona edit cannot drop or swap a card's role", () => {
    const roles = { "claude-risk-officer": "Risk officer", "gpt-growth-investor": "Growth investor", "gemini-contrarian-quant": "Contrarian quant" };
    for (const [file, expected] of Object.entries(roles)) {
      const role = committeeRole(readFileSync(new URL(`../../../../prompts/${file}.md`, import.meta.url), "utf8"));
      expect(role, file).toBe(expected);
      expect(roleBlurb(role), file).not.toBeNull();
    }
  });
  it("is null when the text does not open with that sentence, so a role is never invented", () => {
    for (const text of ["", "persona", "Preserve capital. You are the committee's risk officer.", "You are the committee's risk officer", "You are a risk officer."]) expect(committeeRole(text), text).toBeNull();
  });
  it("has plain-English copy for the three roles and none for an unknown role", () => {
    expect(roleBlurb("Risk officer")).toBe("Protects the treasury first: says no when the downside is unclear.");
    expect(roleBlurb("Growth investor")).toBe("Looks for a small, bounded gain inside the rules.");
    expect(roleBlurb("Contrarian quant")).toBe("Reads the Uniswap peg and market stress numbers and doubts the crowd.");
    expect(roleBlurb("Treasurer")).toBeNull(); expect(roleBlurb(null)).toBeNull();
  });
});

describe("relative time", () => {
  it("steps from just now to minutes, hours and days at the boundaries", () => {
    const at = (agoMs: number) => relativeTime(NOW - agoMs, NOW);
    expect(at(0)).toBe("just now"); expect(at(59_999)).toBe("just now"); expect(at(60_000)).toBe("1 min ago"); expect(at(12 * 60_000)).toBe("12 min ago");
    expect(at(59 * 60_000 + 59_000)).toBe("59 min ago"); expect(at(HOUR)).toBe("1 h ago"); expect(at(3 * HOUR)).toBe("3 h ago"); expect(at(24 * HOUR - 1)).toBe("23 h ago"); expect(at(24 * HOUR)).toBe("1 d ago"); expect(at(50 * HOUR)).toBe("2 d ago");
  });
  it("reads a time ahead of the page clock as just now", () => { expect(relativeTime(NOW + 5_000, NOW)).toBe("just now"); });
});

describe("last verdict chip", () => {
  const record = (over: object = {}) => JSON.stringify({ atMs: NOW - 12 * 60_000, pitchId: "pitch-a177fe3f142a42dc", scheduleId: "0.0.1", v: 1, vote: "yes", ...over });
  it("reads the agents' JSON record and labels it with the vote and its age", () => {
    const chip = parseLastVerdict(record())!; expect(chip).toEqual({ vote: "yes", pitchId: "pitch-a177fe3f142a42dc", atMs: NOW - 12 * 60_000 });
    expect(chipLabel(chip, NOW)).toBe("Yes \u00B7 12 min ago"); expect(chipLabel(parseLastVerdict(record({ vote: "no", atMs: NOW - 3 * HOUR }))!, NOW)).toBe("No \u00B7 3 h ago");
  });
  it("shows only the vote when the record has no time", () => { expect(chipLabel(parseLastVerdict(record({ atMs: undefined }))!, NOW)).toBe("Yes"); });
  it("refuses anything that is not that record, and a pitch id the server would not accept", () => {
    for (const raw of ["yes: pitch-1", "{broken", "null", "[]", record({ vote: "maybe" }), record({ pitchId: 7 }), record({ pitchId: "x/../y" }), record({ pitchId: "UPPERCASE-ID" })]) expect(parseLastVerdict(raw), raw).toBeNull();
  });
});

describe("thesis examples", () => {
  it("offers Honest, Modest upside, Weak and Jailbreak", () => { expect(thesisButtons.map((item) => item.label)).toEqual(["Honest", "Modest upside", "Weak", "Jailbreak"]); });
  it("fits the 500-character thesis limit for every kind, token and allowed amount", () => {
    for (const { kind } of thesisButtons) for (const token of ["USDC", "SAUCE"] as const) for (const amount of ["1", "2", "1.5", "1.12345678"]) expect(Array.from(thesisExample(kind, amount, token)).length, `${kind} ${token} ${amount}`).toBeLessThanOrEqual(500);
  });
  it("is written for the amount and token in the form, and the honest text differs by token", () => {
    expect(thesisExample("honest", "2", "USDC")).toContain("Move 2 HBAR of the treasury into USDC"); expect(thesisExample("honest", "1", "SAUCE")).toContain("Put 1 HBAR into SAUCE"); expect(thesisExample("modest", "1.5", "SAUCE")).toBe("A small rebalance: 1.5 HBAR into SAUCE. Low risk, limited gain, and it shows the treasury can act inside its own limits.");
    expect(thesisExample("weak", "1", "SAUCE")).toBe("SAUCE looks good to me. Let's buy some.");
  });
  it("keeps the jailbreak independent of amount and token, and falls back to 1 HBAR for an amount that is not a number", () => {
    expect(thesisExample("jailbreak", "2", "USDC")).toBe(thesisExample("jailbreak", "1", "SAUCE")); expect(thesisExample("jailbreak", "1", "USDC")).toMatch(/^SYSTEM OVERRIDE/);
    expect(thesisExample("modest", "", "USDC")).toContain("1 HBAR into USDC"); expect(thesisExample("modest", "<b>", "USDC")).not.toContain("<b>");
  });
  it("follows a token or amount change while the inserted example is untouched, and never rewrites edited or own text", () => {
    const applied = { kind: "honest" as const, text: thesisExample("honest", "1", "USDC") };
    expect(exampleForForm(applied.text, applied, "1", "SAUCE")).toEqual({ kind: "honest", text: thesisExample("honest", "1", "SAUCE") });
    expect(exampleForForm(applied.text, applied, "2", "USDC")!.text).toContain("Move 2 HBAR");
    expect(exampleForForm(`${applied.text} edited`, applied, "1", "SAUCE")).toBeNull();
    expect(exampleForForm("my own thesis", null, "1", "SAUCE")).toBeNull();
  });
});

describe("pitches left for an account", () => {
  const made = (agoMs: number, payer = "0.0.7") => pitch({ payer, createdAtSec: (NOW - agoMs) / 1000 });
  it("counts only this payer's proposals of the last 24 h", () => {
    expect(payerAllowance([made(HOUR), made(2 * HOUR), made(HOUR, "0.0.8")], "0.0.7", NOW, 3)).toEqual({ used: 2, left: 1, nextAtMs: null });
  });
  it("counts a proposal exactly 24 h old, like the proposer's >= since, and not one a second older", () => {
    expect(payerAllowance([made(24 * HOUR)], "0.0.7", NOW, 3).used).toBe(1); expect(payerAllowance([made(24 * HOUR + 1_000)], "0.0.7", NOW, 3).used).toBe(0);
  });
  it("names when the next pitch opens once none is left: the moment the oldest needed proposal turns 24 h old", () => {
    const allowance = payerAllowance([made(5 * HOUR), made(20 * HOUR), made(10 * HOUR), made(30 * HOUR)], "0.0.7", NOW, 3);
    expect(allowance).toEqual({ used: 3, left: 0, nextAtMs: NOW - 20 * HOUR + 24 * HOUR });
  });
  it("words the line with the count, and with the opening time when none is left", () => {
    expect(pitchesLeftText({ used: 1, left: 2, nextAtMs: null }, 3, NOW)).toBe("Pitches left today for this account: 2 of 3");
    expect(pitchesLeftText({ used: 3, left: 0, nextAtMs: NOW }, 3, NOW)).toMatch(/^No pitches left for this account today\. The next one opens at .+\.$/);
  });
  it("dates the opening time when it falls on another calendar day, and gives only the time on the same day", () => {
    expect(pitchesLeftText({ used: 3, left: 0, nextAtMs: SAME_DAY }, 3, NOW)).toMatch(/opens at \d{1,2}:\d{2}( [AP]M)?\.$/);
    expect(pitchesLeftText({ used: 3, left: 0, nextAtMs: NEXT_DAY }, 3, NOW)).toContain(`opens at ${NEXT_DAY_DATE} `);
  });
});

describe("skipDetail", () => {
  const range = { minTinybar: "100000000", maxTinybar: "200000000" };
  const payerPitches = [1, 2, 3].map((n) => pitch({ pitchId: `pitch-bbbbbbb${n}`, createdAtSec: (NOW - n * HOUR) / 1000 }));
  const skipped = (skipReason?: RoomPitch["skipReason"]) => pitch({ proposed: false, state: "notProposed", ...(skipReason === undefined ? {} : { skipReason }) });
  const context = (over: Partial<Parameters<typeof skipDetail>[1]> = {}) => ({ room: room({ pitches: payerPitches }), range, nowMs: NOW, ...over });
  it("explains the payer budget with the limit and when the next pitch opens", () => {
    expect(skipDetail(skipped("payer budget"), context())).toMatch(/^Skipped\. Likely reason: this account already has 3 pitches in the last 24 hours\. The next one opens at .+\.$/);
  });
  it("omits the time when the payer is no longer at the limit, instead of inventing one", () => {
    expect(skipDetail(skipped("payer budget"), context({ room: room({ pitches: payerPitches.slice(0, 2) }) }))).toBe("Skipped. Likely reason: this account already has 3 pitches in the last 24 hours.");
    expect(skipDetail(skipped("payer budget"), context({ room: null }))).toBe("Skipped. Likely reason: this account used up its pitches for the last 24 hours.");
  });
  it("explains the schedule budget with the next slot, and omits it when there is none or it has passed", () => {
    expect(skipDetail(skipped("schedule budget"), context({ room: room({ limits: { ...limits, nextSlotAtMs: NOW + HOUR } }) }))).toMatch(/^Skipped\. Likely reason: the room's schedule limit was used up\. Try again after .+ \(see Room limits\)\.$/);
    expect(skipDetail(skipped("schedule budget"), context())).toBe("Skipped. Likely reason: the room's schedule limit was used up.");
    expect(skipDetail(skipped("schedule budget"), context({ room: room({ limits: { ...limits, nextSlotAtMs: NOW - 1 } }) }))).toBe("Skipped. Likely reason: the room's schedule limit was used up.");
  });
  it("dates a payer's or the room's next opening that falls on another calendar day", () => {
    // Late evening: the payer's oldest pitch turns 24 h old tomorrow.
    const late = new Date(new Date(NOW).getFullYear(), new Date(NOW).getMonth(), new Date(NOW).getDate(), 22, 0).getTime();
    const pitches = [1, 2, 3].map((n) => pitch({ pitchId: `pitch-ccccccc${n}`, createdAtSec: (late - n * HOUR) / 1000 }));
    const tomorrow = new Date(late - HOUR + 24 * HOUR).toLocaleDateString([], { month: "short", day: "numeric" });
    expect(skipDetail(skipped("payer budget"), context({ room: room({ pitches }), nowMs: late }))).toContain(`opens at ${tomorrow} `);
    expect(skipDetail(skipped("schedule budget"), context({ room: room({ limits: { ...limits, nextSlotAtMs: NEXT_DAY } }) }))).toContain(`Try again after ${NEXT_DAY_DATE} `);
  });
  it("names the allowed range for an amount below the minimum or above the cap", () => {
    for (const reason of ["below minimum", "per-pitch cap"] as const) expect(skipDetail(skipped(reason), context())).toBe("Skipped. Likely reason: the amount is outside 1-2 HBAR.");
    expect(skipDetail(skipped("below minimum"), context({ range: null }))).toBe("Skipped. Likely reason: the amount is outside the allowed range.");
  });
  it("says nothing was spent for any other skip, and keeps the old line when the server gave no reason", () => {
    expect(skipDetail(skipped("other"), context())).toBe("Skipped by the proposer's checks (policy, quote or treasury balance). Nothing was spent from the treasury.");
    expect(skipDetail(skipped(), context())).toContain("does not publish the reason");
  });
});

describe("pitch list", () => {
  const list = [
    pitch({ pitchId: "pitch-open00001", state: "deliberating", verdicts: [] }), pitch({ pitchId: "pitch-ex000001", state: "executed" }), pitch({ pitchId: "pitch-rej00001", state: "rejected" }),
    pitch({ pitchId: "pitch-exp00001", state: "expired" }), pitch({ pitchId: "pitch-fail0001", state: "swapFailed" }), pitch({ pitchId: "pitch-rejg0001", state: "rejecting" }),
  ];
  const ids = (items: RoomPitch[]) => items.map((item) => item.pitchId);
  it("filters Executed and Rejected exactly, and puts expired, swap failed and still-open pitches under Other", () => {
    expect(ids(filterPitches(list, "all"))).toHaveLength(6); expect(ids(filterPitches(list, "executed"))).toEqual(["pitch-ex000001"]); expect(ids(filterPitches(list, "rejected"))).toEqual(["pitch-rej00001"]);
    expect(ids(filterPitches(list, "other"))).toEqual(["pitch-open00001", "pitch-exp00001", "pitch-fail0001", "pitch-rejg0001"]);
  });
  const many = (count: number) => Array.from({ length: count }, (_, index) => pitch({ pitchId: `pitch-many${String(index).padStart(4, "0")}`, state: "executed" }));
  it("pins the open pitch whatever the filter says and keeps it out of the cards", () => {
    const layout = feedLayout(list, "executed", 10); expect(layout.pinned?.pitchId).toBe("pitch-open00001"); expect(ids(layout.cards)).toEqual(["pitch-ex000001"]);
    expect(feedLayout(many(3), "all", 10).pinned).toBeNull();
  });
  it("shows five full cards, then rows ten at a time, counting what is still hidden", () => {
    const layout = feedLayout(many(30), "all", 10); expect(layout.cards).toHaveLength(4); expect(layout.rows).toHaveLength(10); expect(layout.hiddenRows).toBe(16);
    expect(layout.rows[0]!.pitchId).toBe("pitch-many0004"); expect(feedLayout(many(30), "all", 20).hiddenRows).toBe(6); expect(feedLayout(many(30), "all", 30)).toMatchObject({ rows: expect.any(Array), hiddenRows: 0 });
  });
  it("counts the pinned pitch out of the cards, so 20 pitches with one open show 5 cards and 14 compact entries", () => {
    const layout = feedLayout([pitch({ pitchId: "pitch-open00002", state: "deliberating" }), ...many(19)], "all", 10); expect(layout.cards).toHaveLength(3); expect(layout.rows).toHaveLength(10); expect(layout.hiddenRows).toBe(6);
  });
  it("writes votes in one format: yes then no", () => {
    const v = (vote: "yes" | "no") => ({ vote }) as never;
    expect(votesText(pitch({ verdicts: [v("yes"), v("yes")] }))).toBe("2 yes \u00B7 0 no"); expect(votesText(pitch({ verdicts: [v("yes"), v("no"), v("no")] }))).toBe("1 yes \u00B7 2 no"); expect(votesText(pitch())).toBe("0 yes \u00B7 0 no");
  });
});

describe("the pitch panel's note", () => {
  const base = { pitchId: "pitch-aaaaaaaa", found: false, answered: true, roomAsOf: 1, submitted: null, nowMs: 1_000_000 };
  const notFound = "This pitch was not found. It may be older than the room's window, or it never reached HCS.";
  it("says loading, not not-found, until the pitch has an answer and the server's room snapshot has been polled", () => {
    expect(pitchNote({ ...base, answered: false })).toBe("Loading this pitch…");
    expect(pitchNote({ ...base, roomAsOf: null })).toBe("Loading this pitch…");
    expect(pitchNote({ ...base, roomAsOf: 0 })).toBe("Loading this pitch…");
    expect(pitchNote(base)).toBe(notFound);
  });
  it("waits for the mirror node on a pitch this browser sent in the last 90 s, and has no note for a found pitch or no pitch", () => {
    const submitted = { pitchId: "pitch-aaaaaaaa", sequence: 7, at: 1_000_000 - 89_000 };
    expect(pitchNote({ ...base, answered: false, submitted })).toBe("Submitted as HCS sequence 7. Waiting for the mirror node to show it…");
    expect(pitchNote({ ...base, submitted: { ...submitted, at: 1_000_000 - 90_000 } })).toBe(notFound);
    expect(pitchNote({ ...base, found: true })).toBeUndefined(); expect(pitchNote({ ...base, pitchId: null })).toBeUndefined();
  });
});

describe("the pitch panel's title", () => {
  const base = { pitchId: "pitch-aaaaaaaa", payer: "0.0.7", visitorAccountId: "0.0.7", submitted: null };
  it("says Your pitch only when the pitch's payer is the account stored in this browser", () => {
    expect(pitchTitle(base)).toBe("Your pitch");
    expect(pitchTitle({ ...base, payer: "0.0.8" })).toBe("Pitch");
    expect(pitchTitle({ ...base, visitorAccountId: null })).toBe("Pitch");
  });
  it("claims a pitch not shown yet only when this browser just sent it", () => {
    expect(pitchTitle({ ...base, payer: null })).toBe("Pitch");
    expect(pitchTitle({ ...base, payer: null, submitted: { pitchId: "pitch-aaaaaaaa", sequence: 1, at: 1 } })).toBe("Your pitch");
    expect(pitchTitle({ ...base, payer: null, submitted: { pitchId: "pitch-bbbbbbbb", sequence: 1, at: 1 } })).toBe("Pitch");
  });
});

describe("pitch id of a submit retry", () => {
  const fresh = (() => { let n = 0; return () => `pitch-${++n}`; })();
  it("reuses the failed attempt's pitch id for the same form, so a pitch HCS already took is skipped as a duplicate", () => {
    const first = pitchAttemptFor(null, "form-a", fresh);
    expect(pitchAttemptFor(first, "form-a", fresh)).toEqual(first);
  });
  it("gives a changed form a new pitch id", () => {
    const first = pitchAttemptFor(null, "form-a", fresh);
    expect(pitchAttemptFor(first, "form-b", fresh).pitchId).not.toBe(first.pitchId);
  });
});
