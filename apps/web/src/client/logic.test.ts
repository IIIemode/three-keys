import { describe, expect, it } from "vitest";
import type { RoomSnapshot } from "@three-keys/application";
import type { CommitteeView } from "../views.js";
import { formatDuration, formatHbar, isAutomaticReason, isFinal, newPoll, pollFailed, pollIsStale, pollSucceeded, reasonText, roomGate, verdictSlots } from "./logic.js";

const NOW = 2_000_000_000_000;
const limits = { schedulesLastHour: 0, maxSchedulesPerHour: 8, schedulesToday: 0, maxSchedulesPerDay: 30, treasurySpentTodayTinybar: "0", dailyCapTinybar: "2000000000", nextSlotAtMs: null };
const room = (over: Partial<RoomSnapshot> = {}): RoomSnapshot => ({ asOf: NOW, open: null, pitches: [], requests: 0, uniquePayers: 0, schedules: 0, executed: 0, rejected: 0, limits, ...over });
const committee = (over: Partial<CommitteeView> = {}): CommitteeView => ({ ready: true, reason: "ready", asOf: 1, treasury: null, peg: null, stress: null, limits, pitchRange: { minTinybar: "100000000", maxTinybar: "200000000" }, ...over });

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
