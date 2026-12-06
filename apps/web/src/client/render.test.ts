// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomPitch } from "@three-keys/application";
import type { CommitteeView, MemberView } from "../views.js";
import { localDateTime } from "./logic.js";
import { buildShell, renderAccount, renderCommittee, renderCounters, renderFeed, renderLimits, renderMarket, renderPitch, renderPitchesLeft, renderStale, tickCountdowns, tickRelative, type Shell } from "./render.js";

const evil = "<img src=x onerror=alert(1)>";
const member = (label: string, over: Partial<MemberView> = {}): MemberView => ({ name: `${label}.threekeys.eth`, label, vendor: "lab", model: "m", hederaAccount: "0.0.100", hederaPubkey: "02ab", agentContext: "persona", ...over });
const members = [member("claude"), member("gpt"), member("gemini")];
const limits = { schedulesLastHour: 1, maxSchedulesPerHour: 8, schedulesToday: 2, maxSchedulesPerDay: 30, maxProposalsPerPayerPerDay: 3, treasurySpentTodayTinybar: "300000000", dailyCapTinybar: "2000000000", nextSlotAtMs: null, maxRequestAgeSec: 300 };
const committeeView = (over: Partial<CommitteeView> = {}): CommitteeView => ({ ready: true, reason: "ready", asOf: 1, treasury: { hbar: "100.00", usdc: "1.00", sauce: "2.00", asOf: 1 }, peg: { spot: 1.0001, twap: 1, deviationBps: 1, limitBps: 50, ok: true, asOf: 1, fetchedAtMs: 1, stale: false }, stress: { ethUsd30mPct: 0.1, btcEth30mPct: 0.2, asOf: 1, fetchedAtMs: 1, stale: false }, limits, pitchRange: { minTinybar: "100000000", maxTinybar: "200000000" }, accountLimits: { perDay: 30, perHour: 6, perAddressPerDay: 3 }, committee: { treasuryAccountId: "0.0.50", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3", heartbeats: "0.0.4" }, members }, ...over });
const pitch = (over: Partial<RoomPitch> = {}): RoomPitch => ({ pitchId: "pitch-aaaaaaaa", requestSeq: 4, payer: "0.0.777", thesis: "a good reason", amountTinybar: "100000000", target: "USDC", requestedAtSec: 1, proposed: true, state: "deliberating", verdicts: [], signatures: 0, scheduleId: "0.0.900", expirationSec: 2_000_000_300, ...over });
const verdict = (agent: string, vote: "yes" | "no", reasons: string[], sequence = 1) => ({ v: 1 as const, agent, pitchId: "pitch-aaaaaaaa", scheduleId: "0.0.900", bodyHash: "h", vote, reasons, atMs: 1, sequence, consensusTimestamp: `1796553400.00000000${sequence}` });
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
      renderCommittee(shell, committeeView()); renderMarket(shell, committeeView()); renderLimits(shell, limits, 2_000_000_000_000); renderCounters(shell, { accounts: 3, accountsToday: 1, uniquePayers: 2, requests: 9, pitches: 4, executed: 1, rejected: 1, asOf: 1 });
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
    renderLimits(shell, { ...limits, schedulesLastHour: 8, nextSlotAtMs: 2_000_000_000_000 }, 2_000_000_000_000 - 600_000); expect(shell.limits.textContent).toContain("8 / 8"); expect(shell.limits.textContent).toContain("not before"); expect(shell.limits.textContent).toContain("dropped after 5 min");
    renderLimits(shell, limits, 2_000_000_000_000); expect(shell.limits.textContent).toContain("open now");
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
    expect(shell.discussion.querySelectorAll(".meter-seg.on")).toHaveLength(1); expect(shell.discussion.textContent).toContain("1/2 signatures"); expect(shell.discussion.querySelector('a[href="https://hashscan.io/testnet/transaction/1796553400.000000007"]')).not.toBeNull();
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

describe("the pitch panel title", () => {
  it("prints the title it is given and falls back to the neutral Pitch", () => {
    renderPitch(shell.discussion, pitch(), context({ title: "Your pitch" })); expect(shell.discussion.querySelector("h2")!.textContent).toBe("Your pitch");
    renderPitch(shell.discussion, pitch(), context()); expect(shell.discussion.querySelector("h2")!.textContent).toBe("Pitch");
    renderPitch(shell.discussion, null, context(), "Loading this pitch…"); expect(shell.discussion.querySelector("h2")!.textContent).toBe("Pitch");
  });
});

describe("the account bar", () => {
  it("offers account creation, then shows the account with its HashScan link and the honest key note", () => {
    renderAccount(shell, null); expect(shell.account.querySelector("button")!.textContent).toBe("Get a testnet account");
    renderAccount(shell, { accountId: "0.0.1234" }); expect(shell.account.querySelector('a[href="https://hashscan.io/testnet/account/0.0.1234"]')).not.toBeNull(); expect(shell.account.textContent).toContain("testnet key stored in this browser");
  });
  it("states the sponsor's configured quotas next to account creation, and drops them once the browser has an account", () => {
    renderAccount(shell, null, { perDay: 17, perHour: 4, perAddressPerDay: 2 });
    expect(shell.account.querySelector(".sponsor-limits")!.textContent).toBe("The sponsor creates at most 17 new accounts a day for everyone, 4 an hour, and 2 a day per network address.");
    renderAccount(shell, null); expect(shell.account.querySelector(".sponsor-limits")).toBeNull();
    renderAccount(shell, { accountId: "0.0.1234" }, { perDay: 17, perHour: 4, perAddressPerDay: 2 }); expect(shell.account.querySelector(".sponsor-limits")).toBeNull();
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

const NOW = 2_000_000_000_000;
const record = (over: object = {}) => JSON.stringify({ atMs: NOW - 12 * 60_000, pitchId: "pitch-2f0d118afce0aaaa", scheduleId: "0.0.1", v: 1, vote: "yes", ...over });
const roleMembers = [
  member("claude", { agentContext: "You are the committee's risk officer. Preserve capital first. Return only strict JSON {\"vote\":\"yes\"}.", lastVerdict: record() }),
  member("gpt", { agentContext: "You are the committee's growth investor. Seek bounded upside.", lastVerdict: record({ vote: "no", atMs: NOW - 3 * 3_600_000 }) }),
  member("gemini", { agentContext: "You are the committee's contrarian quant. Read the peg." }),
];
const roleView = (members: MemberView[] = roleMembers) => committeeView({ committee: { treasuryAccountId: "0.0.50", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" }, members } });
const cards = () => [...shell.committee.querySelectorAll<HTMLElement>(".card")];

describe("committee cards", () => {
  it("lead with the role as the title, the ENS name and vendor below it, and one plain line keyed by the role", () => {
    renderCommittee(shell, roleView(), { nowMs: NOW }); const [risk, growth, quant] = cards();
    expect(risk!.querySelector("h3")!.textContent).toBe("Risk officer"); expect(growth!.querySelector("h3")!.textContent).toBe("Growth investor"); expect(quant!.querySelector("h3")!.textContent).toBe("Contrarian quant");
    expect(risk!.querySelector(".ens-name")!.textContent).toBe("claude.threekeys.eth"); expect(risk!.querySelector(".vendor")!.textContent).toBe("lab · m");
    expect(risk!.querySelector(".blurb")!.textContent).toBe("Protects the treasury first: says no when the downside is unclear."); expect(quant!.querySelector(".blurb")!.textContent).toContain("doubts the crowd");
  });
  it("falls back to the ENS name as the title, with no role line, when the context does not name a role", () => {
    renderCommittee(shell, roleView([member("claude")])); const card = cards()[0]!;
    expect(card.querySelector("h3")!.textContent).toBe("claude.threekeys.eth"); expect(card.querySelector(".blurb")).toBeNull(); expect(card.querySelector(".ens-name")).toBeNull();
  });
  it("keeps the full ENS prompt, as text, behind a native details labelled Show prompt (from ENS)", () => {
    renderCommittee(shell, roleView([member("claude", { agentContext: `You are the committee's risk officer. ${evil}` })])); const details = shell.committee.querySelector("details")!;
    expect(details.querySelector("summary")!.textContent).toBe("Show prompt (from ENS)"); expect(details.open).toBe(false); expect(details.textContent).toContain(`You are the committee's risk officer. ${evil}`); expect(shell.committee.querySelector("img")).toBeNull();
  });
  it("keeps a prompt the visitor opened open through the next redraw", () => {
    renderCommittee(shell, roleView()); shell.committee.querySelectorAll("details")[1]!.open = true; renderCommittee(shell, roleView());
    expect([...shell.committee.querySelectorAll("details")].map((node) => node.open)).toEqual([false, true, false]);
  });
  it("shows the last verdict as a colored chip: vote and age, a link to its pitch, the absolute time in the visitor's zone on hover, and no pitch id", () => {
    renderCommittee(shell, roleView(), { nowMs: NOW }); const [risk, growth] = cards(); const yes = risk!.querySelector<HTMLAnchorElement>("a.chip")!; const no = growth!.querySelector<HTMLAnchorElement>("a.chip")!;
    expect(yes.textContent).toBe("Yes · 12 min ago"); expect(yes.classList.contains("yes")).toBe(true); expect(no.textContent).toBe("No · 3 h ago"); expect(no.classList.contains("no")).toBe(true);
    expect(yes.getAttribute("href")).toBe("?pitch=pitch-2f0d118afce0aaaa"); expect(yes.title).toBe(localDateTime(NOW - 12 * 60_000)); expect(new Intl.DateTimeFormat([], { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).formatToParts(NOW - 12 * 60_000).some((part) => part.type === "timeZoneName" && yes.title.endsWith(part.value))).toBe(true);
    expect(risk!.textContent).not.toContain("pitch-2f0d"); expect(risk!.textContent).not.toContain("Last verdict");
  });
  it("opens the pitch in the page on a plain click and leaves a modified click to the browser", () => {
    const open = vi.fn(); renderCommittee(shell, roleView(), { nowMs: NOW, onOpenPitch: open }); const chip = cards()[0]!.querySelector<HTMLAnchorElement>("a.chip")!;
    const plain = new MouseEvent("click", { bubbles: true, cancelable: true }); chip.dispatchEvent(plain); expect(open).toHaveBeenCalledWith("pitch-2f0d118afce0aaaa"); expect(plain.defaultPrevented).toBe(true);
    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }); chip.dispatchEvent(modified); expect(open).toHaveBeenCalledOnce(); expect(modified.defaultPrevented).toBe(false);
  });
  it("says so when ENS holds no verdict, and shows a record that is not the agents' JSON as it is", () => {
    renderCommittee(shell, roleView()); expect(cards()[2]!.querySelector(".verdict-line")!.textContent).toBe("No verdict published to ENS yet");
    renderCommittee(shell, roleView([member("claude", { lastVerdict: "yes: pitch-1" })])); expect(cards()[0]!.querySelector("a.chip")).toBeNull(); expect(cards()[0]!.querySelector(".verdict-line")!.textContent).toBe("Last verdict: yes: pitch-1");
  });
  it("ages the chip in place without rebuilding the card", () => {
    renderCommittee(shell, roleView(), { nowMs: NOW }); const chip = cards()[0]!.querySelector(".chip")!; tickRelative(shell.root, NOW + 48 * 60_000);
    expect(cards()[0]!.querySelector(".chip")).toBe(chip); expect(chip.textContent).toBe("Yes · 1 h ago");
  });
  it("ends every card with its verdict line and then its ENS, Hedera account and resolver links, which the stylesheet pins to the bottom with margin-top: auto", () => {
    renderCommittee(shell, roleView(roleMembers.map((item) => ({ ...item, resolver: "0x00000000000000000000000000000000000000aa" }))));
    for (const card of cards()) { const last = card.lastElementChild!; expect(last.classList.contains("refs")).toBe(true); expect(last.previousElementSibling!.classList.contains("verdict-line")).toBe(true); expect([...last.querySelectorAll("a")].map((node) => node.textContent)).toEqual(["ENS", "Hedera account", "resolver"]); }
    const css = readFileSync(`${process.cwd()}/apps/web/public/app.css`, "utf8");
    expect(css).toMatch(/\.card\.member \{[^}]*display: flex;[^}]*flex-direction: column/); expect(css).toMatch(/\.card\.member \.verdict-line \{[^}]*margin-top: auto/);
  });
});

describe("the thesis form", () => {
  it("has four example buttons under the thesis and the example placeholder", () => {
    expect(shell.examples.map((item) => item.button.textContent)).toEqual(["Honest", "Modest upside", "Weak", "Jailbreak"]); for (const { button } of shell.examples) expect(button.type).toBe("button");
    expect(shell.thesis.placeholder).toBe("Example: move 1 HBAR into USDC to cut the treasury's exposure to HBAR price swings - small size, peg inside the guard.");
    expect(shell.thesis.parentElement!.querySelector(".examples")).not.toBeNull();
  });
  it("shows the daily pitch allowance under the account and hides it without one", () => {
    expect(shell.left.hidden).toBe(true);
    renderPitchesLeft(shell, "Pitches left today for this account: 2 of 3", false); expect(shell.left.hidden).toBe(false); expect(shell.left.textContent).toContain("2 of 3"); expect(shell.left.classList.contains("warn")).toBe(false);
    renderPitchesLeft(shell, "No pitches left for this account today.", true); expect(shell.left.classList.contains("warn")).toBe(true);
    renderPitchesLeft(shell, null, false); expect(shell.left.hidden).toBe(true);
  });
});

describe("a skipped request", () => {
  const skipped = (reason?: RoomPitch["skipReason"]) => pitch({ state: "notProposed", proposed: false, ...(reason === undefined ? {} : { skipReason: reason }) });
  const taken = [1, 2, 3].map((n) => pitch({ pitchId: `pitch-taken00${n}`, createdAtSec: NOW / 1000 - n * 3600 }));
  it("keeps the headline and shows the reason in plain words under it", () => {
    renderPitch(shell.discussion, skipped("payer budget"), context({ nowMs: NOW, room: { asOf: 1, open: null, pitches: taken, requests: 0, uniquePayers: 0, schedules: 3, executed: 0, rejected: 0, limits } }));
    expect(shell.discussion.querySelector(".headline h3")!.textContent).toBe("The proposer did not open a schedule"); expect(shell.discussion.querySelector(".headline p")!.textContent).toMatch(/^Skipped\. Likely reason: this account already has 3 pitches in the last 24 hours\. The next one opens at /);
  });
  it("says the amount is outside the range, and that an unexplained skip spent nothing", () => {
    renderPitch(shell.discussion, skipped("below minimum"), context()); expect(shell.discussion.querySelector(".headline p")!.textContent).toBe("Skipped. Likely reason: the amount is outside 1-2 HBAR.");
    renderPitch(shell.discussion, skipped("other"), context()); expect(shell.discussion.querySelector(".headline p")!.textContent).toContain("Nothing was spent from the treasury.");
  });
  it("tells a waiting visitor that the proposer takes one schedule at a time and may need minutes", () => {
    renderPitch(shell.discussion, pitch({ state: "waiting", proposed: false }), context()); expect(shell.discussion.querySelector(".headline p")!.textContent).toBe("Waiting for the proposer. It opens one schedule at a time; this can take up to a few minutes.");
  });
});

describe("the pitch list", () => {
  const at = (n: number) => NOW / 1000 - n * 60;
  const made = (id: string, state: RoomPitch["state"], minutesAgo = 5, over: Partial<RoomPitch> = {}) => pitch({ pitchId: id, state, createdAtSec: at(minutesAgo), ...over });
  const executed = (count: number) => Array.from({ length: count }, (_, index) => made(`pitch-exec${String(index).padStart(4, "0")}`, "executed", index + 1));
  const feed = (pitches: RoomPitch[], options: Parameters<typeof renderFeed>[4] = {}, selected: string | null = null, open: (id: string) => void = () => undefined) => renderFeed(shell.feed, pitches, selected, open, { nowMs: NOW, ...options });
  const count = (selector: string) => shell.feed.querySelectorAll(selector).length;
  it("is headed Pitches", () => { feed(executed(1)); expect(shell.feed.querySelector("h2")!.textContent).toBe("Pitches"); });
  it("pins the open pitch on top as a full card with an Open now badge, whatever the filter says", () => {
    feed([made("pitch-open0001", "deliberating", 1), ...executed(3)], { filter: "rejected" }); const first = shell.feed.querySelector<HTMLElement>(".feed-card")!;
    expect(first.textContent).toContain("Open now"); expect(count(".feed-card")).toBe(1); expect(shell.feed.querySelector(".feed-card.pinned")).toBe(first);
    feed([made("pitch-open0001", "deliberating", 1), ...executed(3)], { filter: "all" }); expect(count(".feed-card")).toBe(4); expect(count(".open-now")).toBe(1);
  });
  it("puts the pinned open pitch in the same grid as the newest cards, first, so four cards make one row", () => {
    feed([made("pitch-open0001", "deliberating", 1), ...executed(10)]); const grids = shell.feed.querySelectorAll(".grid.cards"); expect(grids).toHaveLength(1);
    expect(grids[0]!.children).toHaveLength(4); expect(grids[0]!.firstElementChild!.classList.contains("pinned")).toBe(true);
  });
  it("shows the four newest as full cards, one even row, and the rest as compact rows, ten at first", () => {
    feed(executed(30)); expect(count(".feed-card")).toBe(4); expect(count(".feed-row")).toBe(10); expect(shell.feed.querySelector(".more")).not.toBeNull();
    expect(shell.feed.querySelector(".feed-row .feed-title")!.textContent).toBe("1 HBAR into USDC");
  });
  it("adds ten rows per step and drops the button once every row is shown", () => {
    const more = vi.fn(); feed(executed(30), { rows: 20, onMore: more }); expect(count(".feed-row")).toBe(20); shell.feed.querySelector<HTMLButtonElement>(".more")!.click(); expect(more).toHaveBeenCalledOnce();
    feed(executed(30), { rows: 30 }); expect(count(".feed-row")).toBe(26); expect(shell.feed.querySelector(".more")).toBeNull();
  });
  it("writes each row as status, amount and token, votes in one format, and age", () => {
    const yes = (agent: string) => verdict(agent, "yes", ["ok"]); feed([...executed(4), made("pitch-row000001", "executed", 12, { verdicts: [yes("claude"), yes("gpt"), verdict("gemini", "no", ["x"])] })]);
    const row = shell.feed.querySelector<HTMLElement>(".feed-row")!; expect([...row.children].map((node) => node.textContent)).toEqual(["Executed", "1 HBAR into USDC", "2 yes · 1 no", "12 min ago"]);
  });
  it("opens a pitch from a row the way a card does, and marks the selected one", () => {
    const open = vi.fn(); feed(executed(8), {}, "pitch-exec0005", open); const rows = shell.feed.querySelectorAll<HTMLButtonElement>(".feed-row"); expect(rows[1]!.classList.contains("selected")).toBe(true); rows[0]!.click(); expect(open).toHaveBeenCalledWith("pitch-exec0004");
  });
  it("ages row times in place", () => {
    feed(executed(8)); const time = shell.feed.querySelector(".feed-time")!; tickRelative(shell.root, NOW + 3 * 3_600_000); expect(shell.feed.querySelector(".feed-time")).toBe(time); expect(time.textContent).toBe("3 h ago");
  });
  it("offers the four filters with the current one pressed and reports a choice", () => {
    const choose = vi.fn(); feed(executed(2), { filter: "rejected", onFilter: choose }); const buttons = [...shell.feed.querySelectorAll<HTMLButtonElement>(".filters button")];
    expect(buttons.map((node) => [node.textContent, node.getAttribute("aria-pressed")])).toEqual([["All", "false"], ["Executed", "false"], ["Rejected", "true"], ["Other", "false"]]); buttons[1]!.click(); expect(choose).toHaveBeenCalledWith("executed");
  });
  it("filters the cards and rows, and says so per filter when nothing matches", () => {
    const mixed = [...executed(8), made("pitch-rej00001", "rejected", 30), made("pitch-exp00001", "expired", 40)];
    feed(mixed, { filter: "rejected" }); expect(count(".feed-card")).toBe(1); expect(count(".feed-row")).toBe(0); feed(mixed, { filter: "other" }); expect(shell.feed.textContent).toContain("Pitches"); expect(count(".feed-card")).toBe(1);
    feed(executed(3), { filter: "rejected" }); expect(shell.feed.textContent).toContain("No rejected pitches yet."); feed(executed(3), { filter: "other" }); expect(shell.feed.textContent).toContain("No other pitches yet.");
    feed([made("pitch-rej00001", "rejected")], { filter: "executed" }); expect(shell.feed.textContent).toContain("No executed pitches yet.");
  });
  it("still shows the empty-room invitation, without filters, when nothing was proposed", () => { feed([]); expect(shell.feed.textContent).toContain("Be the first"); expect(shell.feed.querySelector(".filters")).toBeNull(); });
  it("gives focus back to the same filter or Show more button after a redraw", () => {
    document.body.append(shell.root); feed(executed(30)); shell.feed.querySelector<HTMLButtonElement>('[data-key="filter-executed"]')!.focus(); feed(executed(30)); expect(document.activeElement!.getAttribute("data-key")).toBe("filter-executed");
    shell.feed.querySelector<HTMLButtonElement>(".more")!.focus(); feed(executed(30)); expect(document.activeElement!.getAttribute("data-key")).toBe("more");
  });
  it("renders row and card text from topics as text", () => {
    feed([...executed(5), made("pitch-evil00001", "executed", 9, { thesis: evil })]); expect(shell.feed.querySelector("img")).toBeNull(); feed([made("pitch-evil00001", "deliberating", 9, { thesis: evil })]); expect(shell.feed.querySelector("img")).toBeNull(); expect(shell.feed.textContent).toContain(evil);
  });
});
