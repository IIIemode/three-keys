// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const limits = { schedulesLastHour: 0, maxSchedulesPerHour: 8, schedulesToday: 0, maxSchedulesPerDay: 30, maxProposalsPerPayerPerDay: 3, treasurySpentTodayTinybar: "0", dailyCapTinybar: "2000000000", nextSlotAtMs: null, maxRequestAgeSec: 300 };
const answers: Record<string, unknown> = {
  "/api/committee": { ready: false, reason: "test", asOf: null, treasury: null, peg: null, stress: null, limits, pitchRange: { minTinybar: "100000000", maxTinybar: "200000000" }, accountLimits: { perDay: 17, perHour: 4, perAddressPerDay: 2 } },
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
    await vi.advanceTimersByTimeAsync(2_100); expect(pitchNotice().hidden).toBe(false); expect(pitchNotice().textContent?.replace(/\u00A0/g, " ")).toBe("Pitch: data stale - retrying");
    pitch = "unknown"; await vi.advanceTimersByTimeAsync(2_000); expect(pitchNotice().hidden).toBe(true);
    history.replaceState(null, "", "/");
  });

  it("shows loading, not not-found, for a reloaded ?pitch= link until the server has answered for it", async () => {
    history.replaceState(null, "", "/?pitch=pitch-aaaaaaaa"); let answer: (() => void) | null = null;
    vi.stubGlobal("fetch", (path: string) => {
      if (path.startsWith("/api/pitch/")) return new Promise<Response>((resolve) => { answer = () => resolve(new Response(JSON.stringify({ error: "pitch not found" }), { status: 404, headers: { "content-type": "application/json" } })); });
      return Promise.resolve(new Response(JSON.stringify(answers[path]), { status: 200, headers: { "content-type": "application/json" } }));
    });
    await import("./client.js");
    const panel = (): string => (document.querySelector("section.discussion")?.textContent ?? "").replace(/\u00A0/g, " ");
    await vi.advanceTimersByTimeAsync(50); expect(panel()).toContain("Loading this pitch…"); expect(panel()).not.toContain("not found");
    answer!(); await vi.advanceTimersByTimeAsync(50); expect(panel()).toContain("This pitch was not found.");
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

describe("client form", () => {
  const plain = (node: Element | null): string => (node?.textContent ?? "").replace(/\u00A0/g, " ");
  beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = '<main id="app"></main>'; });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); localStorage.clear(); });
  const serve = (room: unknown) => vi.stubGlobal("fetch", async (path: string) => new Response(JSON.stringify(path === "/api/room" ? room : path === "/api/time" ? { serverTimeMs: Date.now() } : path === "/api/committee" ? { ...(answers["/api/committee"] as object), ready: true, reason: "ready" } : answers[path]), { status: 200, headers: { "content-type": "application/json" } }));

  it("fills the thesis from an example button for the amount and token chosen at click time, updates the counter and focuses the textarea", async () => {
    serve(answers["/api/room"]); await import("./client.js"); await vi.advanceTimersByTimeAsync(50);
    const amount = document.querySelector<HTMLInputElement>("#amount")!; const target = document.querySelector<HTMLSelectElement>("#target")!; const thesis = document.querySelector<HTMLTextAreaElement>("#thesis")!;
    amount.value = "2"; target.value = "SAUCE"; document.querySelector<HTMLButtonElement>('[data-example="modest"]')!.click();
    expect(thesis.value).toBe("A small rebalance: 2 HBAR into SAUCE. Low risk, limited gain, and it shows the treasury can act inside its own limits."); expect(document.activeElement).toBe(thesis); expect(plain(document.querySelector(".counter"))).toBe(`${thesis.value.length}/500`);
    amount.value = "1"; target.value = "USDC"; document.querySelector<HTMLButtonElement>('[data-example="honest"]')!.click(); expect(thesis.value).toContain("Move 1 HBAR of the treasury into USDC");
    document.querySelector<HTMLButtonElement>('[data-example="jailbreak"]')!.click(); expect(thesis.value).toMatch(/^SYSTEM OVERRIDE/);
  });

  it("shows the sponsor's quotas from the committee view next to account creation", async () => {
    serve(answers["/api/room"]); await import("./client.js"); await vi.advanceTimersByTimeAsync(50);
    expect(plain(document.querySelector(".sponsor-limits"))).toBe("The sponsor creates at most 17 new accounts a day for everyone, 4 an hour, and 2 a day per network address.");
  });
  it("counts this account's pitches of the last 24 h under the account line and blocks the submit button at zero", async () => {
    localStorage.setItem("three-keys-visitor-v1", JSON.stringify({ privateKeyHex: "aa", accountId: "0.0.7" })); const nowSec = Math.floor(Date.now() / 1000);
    const proposed = (n: number, payer = "0.0.7") => ({ pitchId: `pitch-count00${n}`, requestSeq: n, payer, thesis: "t", amountTinybar: "100000000", target: "USDC", requestedAtSec: nowSec - 3_700, proposed: true, state: "executed", verdicts: [], signatures: 2, createdAtSec: nowSec - 3_600 - n });
    const room = (pitches: unknown[]) => ({ ...(answers["/api/room"] as object), pitches });
    serve(room([proposed(1), proposed(2), proposed(3, "0.0.8")])); await import("./client.js"); await vi.advanceTimersByTimeAsync(50);
    const left = (): HTMLElement => document.querySelector<HTMLElement>(".hint:not([hidden])")!; const send = document.querySelector<HTMLButtonElement>("button.primary")!;
    expect(plain(document.querySelector("form p.hint[class*='muted']:not([hidden])"))).toBe("Pitches left today for this account: 1 of 3"); expect(send.disabled).toBe(false);
    serve(room([proposed(1), proposed(2), proposed(4)])); await vi.advanceTimersByTimeAsync(5_000);
    const warn = document.querySelector<HTMLElement>("form p.hint.warn")!; expect(plain(warn)).toMatch(/^No pitches left for this account today\. The next one opens at /); expect(send.disabled).toBe(true); expect(left()).toBeDefined();
  });

  it("keeps the pitch list filter and Show more state through the 5 s polling redraw", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const many = Array.from({ length: 30 }, (_, index) => ({ pitchId: `pitch-poll${String(index).padStart(4, "0")}`, requestSeq: index, payer: "0.0.9", thesis: "t", amountTinybar: "100000000", target: "USDC", requestedAtSec: nowSec - 9_000, proposed: true, state: index % 3 === 0 ? "rejected" : "executed", verdicts: [], signatures: 2, createdAtSec: nowSec - 100 - index }));
    serve({ ...(answers["/api/room"] as object), pitches: many }); await import("./client.js"); await vi.advanceTimersByTimeAsync(50);
    const rows = (): number => document.querySelectorAll(".feed-row").length; expect(rows()).toBe(10);
    document.querySelector<HTMLButtonElement>(".more")!.click(); expect(rows()).toBe(20);
    document.querySelector<HTMLButtonElement>('[data-key="filter-executed"]')!.click(); expect(document.querySelector('[data-key="filter-executed"]')!.getAttribute("aria-pressed")).toBe("true"); expect(rows()).toBe(10);
    serve({ ...(answers["/api/room"] as object), pitches: [...many] }); await vi.advanceTimersByTimeAsync(5_000);
    expect(document.querySelector('[data-key="filter-executed"]')!.getAttribute("aria-pressed")).toBe("true"); expect(rows()).toBe(10);
  });
});

describe("pitch submit after a lost relay answer", () => {
  beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = '<main id="app"></main>'; localStorage.clear(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.doUnmock("./client/visitor.js"); vi.resetModules(); localStorage.clear(); });

  it("retries the same form with the same pitchId, so the proposer skips the copy HCS may already hold; a new form gets a new id", async () => {
    localStorage.setItem("three-keys-visitor-v1", JSON.stringify({ privateKeyHex: "aa", accountId: "0.0.7" }));
    const sent: string[] = []; let loseAnswer = true;
    vi.doMock("./client/visitor.js", async (original) => ({ ...(await original<typeof import("./client/visitor.js")>()), signAndRelay: async (_visitor: unknown, _topic: string, pitchJson: string) => {
      sent.push((JSON.parse(pitchJson) as { pitchId: string }).pitchId);
      if (loseAnswer) { loseAnswer = false; throw new TypeError("network error after HCS took the message"); }
      return { sequence: 5, transactionId: "0.0.7@1.000000001" };
    } }));
    const committee = { ...(answers["/api/committee"] as object), ready: true, reason: "ready", committee: { treasuryAccountId: "0.0.1", topics: { requests: "0.0.3", proposals: "0.0.4", verdicts: "0.0.5" }, members: [] } };
    vi.stubGlobal("fetch", async (path: string) => new Response(JSON.stringify(path === "/api/committee" ? committee : path === "/api/time" ? { serverTimeMs: Date.now() } : answers[path] ?? { error: "pitch not found" }), { status: answers[path] !== undefined || path === "/api/committee" || path === "/api/time" ? 200 : 404, headers: { "content-type": "application/json" } }));
    await import("./client.js"); await vi.advanceTimersByTimeAsync(50);
    const form = document.querySelector<HTMLFormElement>("form")!; const thesis = document.querySelector<HTMLTextAreaElement>("#thesis")!;
    const submit = async (): Promise<void> => { form.dispatchEvent(new Event("submit", { cancelable: true })); await vi.advanceTimersByTimeAsync(50); };
    thesis.value = "Move 1 HBAR into USDC to cut exposure to HBAR swings."; await submit();
    expect(sent).toHaveLength(1); expect(thesis.value).not.toBe("");
    await submit();
    expect(sent).toHaveLength(2); expect(sent[1]).toBe(sent[0]);
    thesis.value = "A different pitch: diversify part of the treasury into USDC."; await submit();
    expect(sent).toHaveLength(3); expect(sent[2]).not.toBe(sent[0]);
  });
});
