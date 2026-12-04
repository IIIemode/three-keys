// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const limits = { schedulesLastHour: 0, maxSchedulesPerHour: 8, schedulesToday: 0, maxSchedulesPerDay: 30, treasurySpentTodayTinybar: "0", dailyCapTinybar: "2000000000", nextSlotAtMs: null };
const answers: Record<string, unknown> = {
  "/api/committee": { ready: false, reason: "test", asOf: null, treasury: null, peg: null, stress: null, limits, pitchRange: { minTinybar: "100000000", maxTinybar: "200000000" } },
  "/api/time": { serverTimeMs: 1 },
  "/api/room": { asOf: 1, open: null, pitches: [], requests: 0, uniquePayers: 0, schedules: 0, executed: 0, rejected: 0, limits },
  "/api/stats": { accounts: 0, accountsToday: 0, uniquePayers: 0, requests: 0, pitches: 0, executed: 0, rejected: 0, asOf: 1 },
};

describe("client polling", () => {
  beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = '<main id="app"></main>'; });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });

  it("marks the panels of a failing poll as stale, leaves the others alone, and clears the mark when the poll recovers", async () => {
    let roomUp = true;
    vi.stubGlobal("fetch", async (path: string) => {
      if (path === "/api/room" && !roomUp) throw new TypeError("offline");
      return new Response(JSON.stringify(answers[path]), { status: 200, headers: { "content-type": "application/json" } });
    });
    await import("./client.js");
    const notices = (): Array<[boolean, string]> => [...document.querySelectorAll<HTMLElement>(".notice.stale")].map((node): [boolean, string] => [node.hidden === true, (node.textContent ?? "").replace(/\u00A0/g, " ")]);
    await vi.advanceTimersByTimeAsync(50);
    expect(notices().every(([hidden]) => hidden)).toBe(true);
    roomUp = false; await vi.advanceTimersByTimeAsync(5_000);
    expect(notices()).toEqual([[true, ""], [false, "Limits, counters and feed: data stale - retrying"], [true, ""]]);
    roomUp = true; await vi.advanceTimersByTimeAsync(5_000);
    expect(notices().every(([hidden]) => hidden)).toBe(true);
  });

  it("marks the pitch panel stale when the pitch poll fails, but not when the server answers that the pitch is unknown", async () => {
    history.replaceState(null, "", "/?pitch=pitch-aaaaaaaa"); let pitch: "down" | "unknown" = "down";
    vi.stubGlobal("fetch", async (path: string) => {
      if (path.startsWith("/api/pitch/")) { if (pitch === "down") throw new TypeError("offline"); return new Response(JSON.stringify({ error: "pitch not found" }), { status: 404, headers: { "content-type": "application/json" } }); }
      return new Response(JSON.stringify(answers[path]), { status: 200, headers: { "content-type": "application/json" } });
    });
    await import("./client.js");
    const pitchNotice = (): HTMLElement => document.querySelectorAll<HTMLElement>(".notice.stale")[2]!;
    await vi.advanceTimersByTimeAsync(2_100); expect(pitchNotice().hidden).toBe(false); expect(pitchNotice().textContent?.replace(/\u00A0/g, " ")).toBe("Your pitch: data stale - retrying");
    pitch = "unknown"; await vi.advanceTimersByTimeAsync(2_000); expect(pitchNotice().hidden).toBe(true);
    history.replaceState(null, "", "/");
  });

  it("marks a poll whose request hangs as stale once its data is older than three intervals", async () => {
    let roomHangs = false;
    vi.stubGlobal("fetch", (path: string) => path === "/api/room" && roomHangs ? new Promise<Response>(() => undefined) : Promise.resolve(new Response(JSON.stringify(answers[path]), { status: 200, headers: { "content-type": "application/json" } })));
    await import("./client.js");
    await vi.advanceTimersByTimeAsync(50); roomHangs = true; await vi.advanceTimersByTimeAsync(5_000);
    const room = (): HTMLElement => document.querySelectorAll<HTMLElement>(".notice.stale")[1]!;
    await vi.advanceTimersByTimeAsync(10_000); expect(room().hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(6_000); expect(room().hidden).toBe(false); expect(room().textContent?.replace(/\u00A0/g, " ")).toContain("data stale - retrying");
  });
  it("marks a poll whose very first request never completes as stale after three intervals from that attempt", async () => {
    vi.stubGlobal("fetch", (path: string) => path === "/api/room" ? new Promise<Response>(() => undefined) : Promise.resolve(new Response(JSON.stringify(answers[path]), { status: 200, headers: { "content-type": "application/json" } })));
    await import("./client.js");
    const room = (): HTMLElement => document.querySelectorAll<HTMLElement>(".notice.stale")[1]!;
    await vi.advanceTimersByTimeAsync(15_000); expect(room().hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000); expect(room().hidden).toBe(false); expect(room().textContent?.replace(/\u00A0/g, " ")).toContain("data stale - retrying");
  });
});
