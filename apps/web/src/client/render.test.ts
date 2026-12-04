// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomPitch } from "@three-keys/application";
import type { CommitteeView, MemberView } from "../views.js";
import { buildShell, renderAccount, renderCommittee, renderCounters, renderFeed, renderLimits, renderMarket, renderPitch, renderStale, tickCountdowns, type Shell } from "./render.js";

const evil = "<img src=x onerror=alert(1)>";
const member = (label: string, over: Partial<MemberView> = {}): MemberView => ({ name: `${label}.threekeys.eth`, label, vendor: "lab", model: "m", hederaAccount: "0.0.100", hederaPubkey: "02ab", agentContext: "persona", ...over });
const members = [member("claude"), member("gpt"), member("gemini")];
const limits = { schedulesLastHour: 1, maxSchedulesPerHour: 8, schedulesToday: 2, maxSchedulesPerDay: 30, treasurySpentTodayTinybar: "300000000", dailyCapTinybar: "2000000000", nextSlotAtMs: null };
const committeeView = (over: Partial<CommitteeView> = {}): CommitteeView => ({ ready: true, reason: "ready", asOf: 1, treasury: { hbar: "100.00", usdc: "1.00", sauce: "2.00", asOf: 1 }, peg: { spot: 1.0001, twap: 1, deviationBps: 1, limitBps: 50, ok: true, asOf: 1, fetchedAtMs: 1, stale: false }, stress: { ethUsd30mPct: 0.1, btcEth30mPct: 0.2, asOf: 1, fetchedAtMs: 1, stale: false }, limits, pitchRange: { minTinybar: "100000000", maxTinybar: "200000000" }, committee: { treasuryAccountId: "0.0.50", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3", heartbeats: "0.0.4" }, members }, ...over });
const pitch = (over: Partial<RoomPitch> = {}): RoomPitch => ({ pitchId: "pitch-aaaaaaaa", requestSeq: 4, payer: "0.0.777", thesis: "a good reason", amountTinybar: "100000000", target: "USDC", requestedAtSec: 1, proposed: true, state: "deliberating", verdicts: [], signatures: 0, scheduleId: "0.0.900", expirationSec: 2_000_000_300, ...over });
const verdict = (agent: string, vote: "yes" | "no", reasons: string[], sequence = 1) => ({ v: 1 as const, agent, pitchId: "pitch-aaaaaaaa", scheduleId: "0.0.900", bodyHash: "h", vote, reasons, atMs: 1, sequence });
const context = (over: Partial<Parameters<typeof renderPitch>[2]> = {}) => ({ committee: committeeView(), nowMs: 2_000_000_000_000, onAgain: () => undefined, ...over });

let shell: Shell;
beforeEach(() => { document.body.innerHTML = '<main id="app"></main>'; shell = buildShell(document.querySelector<HTMLElement>("#app")!); });

describe("no markup from outside reaches the DOM as markup", () => {
  const assertInert = (root: HTMLElement) => { expect(root.querySelector("img")).toBeNull(); expect(root.querySelector("script")).toBeNull(); expect(root.innerHTML).not.toContain("<img"); expect(root.querySelector("[onerror]")).toBeNull(); };
  it("renders ENS-sourced text (name, persona, last verdict) as text", () => {
    renderCommittee(shell, committeeView({ committee: { treasuryAccountId: "0.0.50", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" }, members: [member("claude", { name: evil, agentContext: evil, lastVerdict: evil, vendor: evil, model: evil })] } }));
    assertInert(shell.root); expect(shell.committee.textContent).toContain(evil);
  });
  it("renders a thesis, payer and verdict reasons from topics as text", () => {
    renderPitch(shell.discussion, pitch({ thesis: evil, payer: evil, verdicts: [verdict("claude", "no", [evil, "<script>alert(1)</script>"])] }), context());
    assertInert(shell.root); expect(shell.discussion.textContent).toContain(evil); expect(shell.discussion.textContent).toContain("<script>alert(1)</script>");
  });
  it("renders feed theses as text", () => {
    renderFeed(shell.feed, [pitch({ thesis: evil })], null, () => undefined); assertInert(shell.root); expect(shell.feed.textContent).toContain(evil);
  });
  it("renders a failed-peg reason and an unavailable committee reason as text", () => {
    const { committee: _withheld, ...withoutCommittee } = committeeView({ ready: false, reason: evil }); renderCommittee(shell, withoutCommittee); assertInert(shell.root); expect(shell.committee.textContent).toContain(evil);
  });
  it("renders an account id as text and builds links only to https destinations", () => {
    renderAccount(shell, { accountId: evil }); assertInert(shell.root);
    renderCommittee(shell, committeeView()); renderPitch(shell.discussion, pitch({ state: "executed", executedTimestamp: "1.5" }), context());
    const hrefs = [...shell.root.querySelectorAll("a")].map((node) => node.getAttribute("href")!); expect(hrefs.length).toBeGreaterThan(5);
    for (const href of hrefs) expect(href).toMatch(/^https:\/\//);
    for (const anchor of shell.root.querySelectorAll("a")) { expect(anchor.getAttribute("rel")).toContain("noreferrer"); expect(anchor.getAttribute("target")).toBe("_blank"); }
  });
});

describe("the shell is built once and polling only patches data panels", () => {
  it("keeps the form's elements, typed text and focus through every panel redraw", () => {
    const form = shell.form; const thesis = shell.thesis; thesis.value = "my half-written thesis"; thesis.focus(); shell.amount.value = "1.7"; shell.target.value = "SAUCE";
    for (let round = 0; round < 3; round += 1) {
      renderCommittee(shell, committeeView()); renderMarket(shell, committeeView()); renderLimits(shell, limits); renderCounters(shell, { accounts: 3, accountsToday: 1, uniquePayers: 2, requests: 9, pitches: 4, executed: 1, rejected: 1, asOf: 1 });
      renderFeed(shell.feed, [pitch()], null, () => undefined); renderPitch(shell.discussion, pitch({ signatures: round }), context());
    }
    expect(shell.form).toBe(form); expect(shell.root.contains(thesis)).toBe(true); expect(thesis.value).toBe("my half-written thesis"); expect(shell.amount.value).toBe("1.7"); expect(shell.target.value).toBe("SAUCE"); expect(document.activeElement).toBe(thesis);
  });
  it("never puts the form inside a panel that polling replaces", () => {
    for (const panel of [shell.committee, shell.market, shell.limits, shell.counters, shell.discussion, shell.feed]) expect(panel.contains(shell.form)).toBe(false);
  });
});

describe("panels", () => {
  it("shows the three committee cards with ENS, account and resolver links", () => {
    renderCommittee(shell, committeeView({ committee: { treasuryAccountId: "0.0.50", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" }, members: members.map((item) => ({ ...item, resolver: "0x00000000000000000000000000000000000000aa", lastVerdict: "yes: pitch-1" })) } }));
    expect(shell.committee.querySelectorAll(".card")).toHaveLength(3);
    expect(shell.committee.querySelector('a[href="https://sepolia.app.ens.domains/claude.threekeys.eth"]')).not.toBeNull(); expect(shell.committee.querySelector('a[href^="https://sepolia.etherscan.io/address/0x"]')).not.toBeNull(); expect(shell.committee.textContent).toContain("Last verdict: yes: pitch-1");
  });
  it("links the treasury and the topics on HashScan", () => {
    renderCommittee(shell, committeeView()); const hrefs = [...shell.links.querySelectorAll("a")].map((node) => node.getAttribute("href"));
    expect(hrefs).toEqual(expect.arrayContaining(["https://hashscan.io/testnet/account/0.0.50", "https://hashscan.io/testnet/topic/0.0.1", "https://hashscan.io/testnet/topic/0.0.4"]));
  });
  it("says why the room refuses pitches when the committee does not match the treasury", () => {
    renderCommittee(shell, committeeView({ ready: false, reason: "committee keys differ from treasury keys" })); expect(shell.committee.textContent).toContain("refusing pitches: committee keys differ from treasury keys");
  });
  it("shows peg, deviation against its limit, stress and treasury balances", () => {
    renderMarket(shell, committeeView()); expect(shell.market.textContent).toContain("1.0001"); expect(shell.market.textContent).toContain("limit 50"); expect(shell.market.textContent).toContain("ETH/USD"); expect(shell.market.textContent).toContain("100.00");
  });
  it("marks a failed peg guard", () => {
    renderMarket(shell, committeeView({ peg: { spot: 0.98, twap: 0.99, deviationBps: 200, limitBps: 50, ok: false, asOf: 1, fetchedAtMs: 1, stale: false } })); expect(shell.market.querySelector(".fact-value.no")).not.toBeNull();
  });
  it("shows the proposer limits and the next free slot", () => {
    renderLimits(shell, { ...limits, schedulesLastHour: 8, nextSlotAtMs: 2_000_000_000_000 }); expect(shell.limits.textContent).toContain("8 / 8"); expect(shell.limits.textContent).toContain("about");
    renderLimits(shell, limits); expect(shell.limits.textContent).toContain("open now");
  });
  it("shows the five counters", () => {
    renderCounters(shell, { accounts: 3, accountsToday: 1, uniquePayers: 2, requests: 9, pitches: 4, executed: 1, rejected: 1, asOf: 1 });
    for (const label of ["Accounts created", "Unique pitchers", "Pitches proposed", "Executed", "Rejected"]) expect(shell.counters.textContent).toContain(label);
  });
});

describe("the pitch panel across the four states", () => {
  it("waiting: the request is on HCS and no verdict cards exist yet", () => {
    renderPitch(shell.discussion, pitch({ state: "waiting", proposed: false }), context()); expect(shell.discussion.textContent).toContain("Waiting for the proposer"); expect(shell.discussion.querySelectorAll(".verdict")).toHaveLength(0);
  });
  it("deliberating: one card per agent, pending ones marked, a 1/2 signature meter and a countdown", () => {
    renderPitch(shell.discussion, pitch({ signatures: 1, verdicts: [verdict("claude", "yes", ["sound"], 7)] }), context());
    expect(shell.discussion.querySelectorAll(".verdict")).toHaveLength(3); expect(shell.discussion.querySelectorAll(".verdict.yes")).toHaveLength(1); expect(shell.discussion.querySelectorAll(".verdict.pending")).toHaveLength(2);
    expect(shell.discussion.querySelectorAll(".meter-seg.on")).toHaveLength(1); expect(shell.discussion.textContent).toContain("1/2 signatures"); expect(shell.discussion.querySelector('a[href="https://hashscan.io/testnet/topic/0.0.3/message/7"]')).not.toBeNull();
    expect(shell.discussion.querySelector("[data-expires]")!.textContent).toBe("5:00");
  });
  it("labels agents' fixed refusals as automatic refusals and keeps free text as is", () => {
    renderPitch(shell.discussion, pitch({ verdicts: [verdict("claude", "no", ["READ_FAILED"]), verdict("gpt", "no", ["PEG_GUARD", "too risky"])] }), context());
    const text = shell.discussion.textContent!; expect(text).toContain("automatic refusal: READ_FAILED"); expect(text).toContain("automatic refusal: PEG_GUARD"); expect(text).toContain("too risky"); expect(text).not.toContain("automatic refusal: too risky");
  });
  it("shows at most three reasons per verdict", () => {
    renderPitch(shell.discussion, pitch({ verdicts: [verdict("claude", "no", ["one", "two", "three", "four"])] }), context()); expect(shell.discussion.querySelectorAll(".verdict .reasons li")).toHaveLength(3);
  });
  it("counts the countdown down in place without rebuilding the panel", () => {
    renderPitch(shell.discussion, pitch(), context()); const node = shell.discussion.querySelector("[data-expires]")!;
    tickCountdowns(shell.discussion, 2_000_000_000_000 + 90_000); expect(shell.discussion.querySelector("[data-expires]")).toBe(node); expect(node.textContent).toBe("3:30");
  });
  it("executed: success headline, both HashScan links, and a way to pitch again", () => {
    const again = vi.fn(); renderPitch(shell.discussion, pitch({ state: "executed", signatures: 2, outcome: "SUCCESS", executedTimestamp: "1796320178.114330947" }), context({ onAgain: again }));
    expect(shell.discussion.textContent).toContain("Executed: the treasury paid"); expect(shell.discussion.querySelector('a[href="https://hashscan.io/testnet/schedule/0.0.900"]')).not.toBeNull(); expect(shell.discussion.querySelector('a[href="https://hashscan.io/testnet/transaction/1796320178.114330947"]')).not.toBeNull();
    shell.discussion.querySelector<HTMLButtonElement>("button")!.click(); expect(again).toHaveBeenCalledOnce(); expect(shell.discussion.querySelector("[data-expires]")).toBeNull();
  });
  it.each([["swapFailed", "Approved, but the swap failed"], ["rejected", "Rejected by the committee"], ["expired", "Expired before two signatures"], ["notProposed", "The proposer did not open a schedule"]] as const)("%s: states the outcome and offers pitch again", (state, headline) => {
    renderPitch(shell.discussion, pitch({ state, proposed: state !== "notProposed" }), context()); expect(shell.discussion.textContent).toContain(headline); expect(shell.discussion.querySelector("button")!.textContent).toBe("Pitch again");
  });
  it("tells the unproposed-request story honestly", () => {
    renderPitch(shell.discussion, pitch({ state: "notProposed", proposed: false }), context()); expect(shell.discussion.textContent).toContain("does not publish the reason");
  });
  it("shows a note when the pitch is not known yet", () => {
    renderPitch(shell.discussion, null, context(), "Submitted as HCS sequence 4. Waiting for the mirror node to show it…"); expect(shell.discussion.textContent).toContain("Waiting for the mirror node");
  });
});

describe("the feed", () => {
  it("lists proposed pitches, marks the open one and reports clicks", () => {
    const open = vi.fn(); renderFeed(shell.feed, [pitch(), pitch({ pitchId: "pitch-bbbbbbbb", state: "rejected" })], "pitch-bbbbbbbb", open);
    const cards = shell.feed.querySelectorAll<HTMLButtonElement>(".feed-card"); expect(cards).toHaveLength(2); expect(cards[1]!.classList.contains("selected")).toBe(true); cards[0]!.click(); expect(open).toHaveBeenCalledWith("pitch-aaaaaaaa");
  });
  it("invites the first pitch when nothing was proposed", () => { renderFeed(shell.feed, [], null, () => undefined); expect(shell.feed.textContent).toContain("Be the first"); });
});

describe("the account bar", () => {
  it("offers account creation, then shows the account with its HashScan link and the honest key note", () => {
    renderAccount(shell, null); expect(shell.account.querySelector("button")!.textContent).toBe("Get a testnet account");
    renderAccount(shell, { accountId: "0.0.1234" }); expect(shell.account.querySelector('a[href="https://hashscan.io/testnet/account/0.0.1234"]')).not.toBeNull(); expect(shell.account.textContent).toContain("testnet key stored in this browser");
  });
});

describe("freshness marks", () => {
  it("shows 'peg data stale' instead of 'peg holds' when the peg reading is stale", () => {
    const view = committeeView(); renderMarket(shell, view); expect(shell.market.textContent).toContain("peg holds"); expect(shell.market.textContent).not.toContain("peg data stale");
    renderMarket(shell, committeeView({ peg: { ...view.peg!, stale: true } })); expect(shell.market.textContent).toContain("peg data stale"); expect(shell.market.textContent).not.toContain("peg holds");
  });
  it("labels a stale stress reading", () => {
    const view = committeeView(); renderMarket(shell, committeeView({ stress: { ...view.stress!, stale: true } })); expect(shell.market.textContent).toContain("ETH/USD 30 min (stale)");
  });
  it("shows the retry notice only while stale, naming the panel", () => {
    expect(shell.stale.room.hidden).toBe(true);
    renderStale(shell.stale.room, "Limits", true); expect(shell.stale.room.hidden).toBe(false); expect(shell.stale.room.textContent).toBe("Limits: data stale - retrying");
    renderStale(shell.stale.room, "Limits", false); expect(shell.stale.room.hidden).toBe(true); expect(shell.stale.room.textContent).toBe("");
  });
  it("shows a rejecting pitch as open, with its own headline and no pitch-again button", () => {
    renderPitch(shell.discussion, pitch({ state: "rejecting" }), context()); expect(shell.discussion.textContent).toContain("Rejected - waiting for the schedule to be deleted"); expect(shell.discussion.querySelector("button")).toBeNull();
  });
});
