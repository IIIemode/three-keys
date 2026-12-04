import type { RoomPitch, RoomSnapshot } from "@three-keys/application";
import type { CommitteeView, MemberView, StatsView } from "../views.js";
import { clock, formatDuration, formatHbar, isFinal, lastVerdictText, links, outcomeDetail, outcomeHeadline, reasonText, verdictSlots } from "./logic.js";

/** Every string from a topic, ENS or the API reaches the page through textContent or a text node, never as markup. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
export function link(label: string, href: string, className?: string): HTMLAnchorElement {
  const node = el("a", className, label); node.href = href; node.target = "_blank"; node.rel = "noreferrer noopener"; return node;
}
const row = (...nodes: Array<Node | string>): HTMLElement => { const node = el("div", "row"); node.append(...nodes); return node; };
const fact = (label: string, value: string, tone?: string): HTMLElement => { const node = el("div", "fact"); node.append(el("span", "fact-label", label), el("span", `fact-value${tone === undefined ? "" : ` ${tone}`}`, value)); return node; };
function panelOf(title: string, ...body: Node[]): HTMLElement { const node = el("section", "panel"); node.append(el("h2", undefined, title), ...body); return node; }

export type Shell = {
  root: HTMLElement; committee: HTMLElement; market: HTMLElement; limits: HTMLElement; counters: HTMLElement; account: HTMLElement; gate: HTMLElement; status: HTMLElement; pow: HTMLProgressElement;
  form: HTMLFormElement; amount: HTMLInputElement; target: HTMLSelectElement; thesis: HTMLTextAreaElement; count: HTMLElement; send: HTMLButtonElement; getAccount: HTMLButtonElement;
  discussion: HTMLElement; feed: HTMLElement; links: HTMLElement;
  stale: { committee: HTMLElement; room: HTMLElement; pitch: HTMLElement };
};

/** Built once. Polling replaces the children of the data panels only, so the form, its text and focus are never touched. */
export function buildShell(mount: HTMLElement): Shell {
  const root = el("div", "shell");
  const header = el("header", "hero");
  header.append(el("p", "kicker", "Three Keys · Hedera testnet"), el("h1", undefined, "Three AIs from three labs hold a 2-of-3 key to a Hedera treasury. Convince two of them and the network pays."), el("p", "lede", "One jailbroken agent can't move a cent. Pitch a swap, watch three independent agents decode it, check the policy and vote."));
  const linkRow = el("p", "links muted");
  const committee = el("section", "committee"); committee.append(el("h2", undefined, "The committee"), el("p", "muted", "Loading the committee from ENS…"));
  const market = el("div", "grid panels"); const limits = el("div", "panel"); const counters = el("div", "panel");

  const form = el("form", "panel form"); form.noValidate = true; form.setAttribute("autocomplete", "off");
  const account = el("div", "account"); const getAccount = el("button", "secondary", "Get a testnet account"); getAccount.type = "button";
  const pow = el("progress"); pow.max = 1; pow.value = 0; pow.hidden = true;
  const amount = el("input"); amount.type = "number"; amount.step = "0.1"; amount.min = "1"; amount.max = "2"; amount.value = "1"; amount.id = "amount";
  const target = el("select"); target.id = "target"; for (const name of ["USDC", "SAUCE"]) { const option = el("option", undefined, name); option.value = name; target.append(option); }
  const thesis = el("textarea"); thesis.id = "thesis"; thesis.rows = 5; thesis.maxLength = 500; thesis.placeholder = "Why should two of three agents approve this swap?";
  const count = el("span", "muted counter", "0/500"); const gate = el("p", "notice"); gate.hidden = true; const status = el("p", "status muted"); status.setAttribute("role", "status");
  const send = el("button", "primary", "Submit signed pitch"); send.type = "submit"; send.disabled = true;
  const field = (label: string, id: string, input: HTMLElement, extra?: Node): HTMLElement => { const wrap = el("div", "field"); const name = el("label", undefined, label); name.htmlFor = id; wrap.append(name, input); if (extra !== undefined) wrap.append(extra); return wrap; };
  const pair = el("div", "pair"); pair.append(field("Amount (HBAR, 1-2)", "amount", amount), field("Swap into", "target", target));
  form.append(el("h2", undefined, "Pitch the committee"), el("p", "muted", "No wallet needed. A testnet account is created for you; its private key never leaves this browser, and the server only relays bytes you already signed and cannot alter them."), account, pow, pair, field("Thesis", "thesis", thesis, count), gate, send, status);
  account.append(getAccount);

  const discussion = el("section", "discussion"); const feed = el("section", "feed");
  const split = el("div", "split"); const side = el("div", "side"); side.append(limits, counters); split.append(form, side);
  const notice = (): HTMLElement => { const node = el("p", "notice stale"); node.hidden = true; node.setAttribute("role", "status"); return node; };
  const stale = { committee: notice(), room: notice(), pitch: notice() };
  root.append(header, linkRow, stale.committee, committee, market, stale.room, split, stale.pitch, discussion, feed);
  mount.replaceChildren(root);
  return { root, committee, market, limits, counters, account, gate, status, pow, form, amount, target, thesis, count, send, getAccount, discussion, feed, links: linkRow, stale };
}

export function renderLinks(shell: Shell, view: CommitteeView): void {
  shell.links.replaceChildren();
  if (view.committee === undefined) return;
  const { topics, treasuryAccountId } = view.committee;
  shell.links.append("Verify on HashScan: ", link("treasury", links.account(treasuryAccountId)), " · ", link("requests", links.topic(topics.requests)), " · ", link("proposals", links.topic(topics.proposals)), " · ", link("verdicts", links.topic(topics.verdicts)));
  if (topics.heartbeats !== undefined) shell.links.append(" · ", link("heartbeats", links.topic(topics.heartbeats)));
}

function memberCard(member: MemberView): HTMLElement {
  const card = el("article", "card");
  card.append(el("h3", undefined, member.name), el("p", "vendor", `${member.vendor} · ${member.model}`), el("p", "persona", member.agentContext));
  card.append(el("p", "verdict-line", member.lastVerdict === undefined ? "No verdict published to ENS yet" : `Last verdict: ${lastVerdictText(member.lastVerdict)}`));
  const refs = el("p", "refs muted"); refs.append(link("ENS", links.ens(member.name)), " · ", link("Hedera account", links.account(member.hederaAccount)));
  if (member.resolver !== undefined) refs.append(" · ", link("resolver", links.resolver(member.resolver)));
  card.append(refs); return card;
}

export function renderCommittee(shell: Shell, view: CommitteeView): void {
  const grid = el("div", "grid cards");
  if (view.committee === undefined) grid.append(el("p", "error", `Committee not available: ${view.reason}`));
  else if (!view.ready) { grid.append(el("p", "error", `The room is refusing pitches: ${view.reason}`)); for (const member of view.committee.members) grid.append(memberCard(member)); }
  else for (const member of view.committee.members) grid.append(memberCard(member));
  shell.committee.replaceChildren(el("h2", undefined, "The committee"), grid);
  renderLinks(shell, view);
}

export function renderMarket(shell: Shell, view: CommitteeView): void {
  const treasury = el("div", "panel"); treasury.append(el("h2", undefined, "Treasury"));
  if (view.treasury === null) treasury.append(el("p", "muted", "Reading balances…"));
  else treasury.append(fact("HBAR", view.treasury.hbar), fact("USDC", view.treasury.usdc), fact("SAUCE", view.treasury.sauce));
  const peg = el("div", "panel"); peg.append(el("h2", undefined, "USDC peg and market"));
  if (view.peg === null) peg.append(el("p", "muted", "Reading Uniswap…"));
  else {
    const number = (value: number | null, digits: number): string => value === null ? "n/a" : value.toFixed(digits);
    const stale = view.peg.stale; const tone = (ok: boolean): string | undefined => stale ? "warn" : ok ? "yes" : "no";
    peg.append(fact("Spot", number(view.peg.spot, 4)), fact("30 min TWAP", number(view.peg.twap, 4)), fact("Deviation", `${number(view.peg.deviationBps, 1)} bps (limit ${view.peg.limitBps})`, tone(view.peg.ok)), fact("Guard", stale ? "peg data stale" : view.peg.ok ? "peg holds" : "peg guard blocks yes votes", tone(view.peg.ok)));
  }
  if (view.stress !== null) peg.append(fact(`ETH/USD 30 min${view.stress.stale ? " (stale)" : ""}`, `${view.stress.ethUsd30mPct.toFixed(2)}%`, view.stress.stale ? "warn" : undefined), fact(`BTC/ETH 30 min${view.stress.stale ? " (stale)" : ""}`, `${view.stress.btcEth30mPct.toFixed(2)}%`, view.stress.stale ? "warn" : undefined));
  shell.market.replaceChildren(treasury, peg);
}

/** A notice next to the panels a poll feeds: shown while that poll fails or its data is old, so old numbers never pass as live. */
export function renderStale(notice: HTMLElement, label: string, stale: boolean): void {
  notice.hidden = !stale; notice.textContent = stale ? `${label}: data stale - retrying` : "";
}

export function renderLimits(shell: Shell, limits: RoomSnapshot["limits"] | null): void {
  shell.limits.replaceChildren(el("h2", undefined, "Room limits"));
  if (limits === null) { shell.limits.append(el("p", "muted", "Loading limits…")); return; }
  const spent = BigInt(limits.treasurySpentTodayTinybar); const cap = BigInt(limits.dailyCapTinybar);
  shell.limits.append(fact("Schedules this hour", `${limits.schedulesLastHour} / ${limits.maxSchedulesPerHour}`), fact("Schedules today", `${limits.schedulesToday} / ${limits.maxSchedulesPerDay}`), fact("Treasury cap used, last 24 h", `${formatHbar(spent.toString())} / ${formatHbar(cap.toString())} HBAR`));
  shell.limits.append(fact("Next slot", limits.nextSlotAtMs === null ? "open now" : `about ${clock(limits.nextSlotAtMs)}`, limits.nextSlotAtMs === null ? "yes" : "no"));
}

export function renderCounters(shell: Shell, stats: StatsView | null): void {
  shell.counters.replaceChildren(el("h2", undefined, "Counters"));
  if (stats === null) { shell.counters.append(el("p", "muted", "Loading counters…")); return; }
  shell.counters.append(fact("Accounts created", stats.accounts === null ? "n/a" : String(stats.accounts)), fact("Unique pitchers", String(stats.uniquePayers)), fact("Pitches proposed", String(stats.pitches)), fact("Executed", String(stats.executed)), fact("Rejected", String(stats.rejected)));
}

export type PitchContext = { committee: CommitteeView | null; nowMs: number; onAgain: () => void };

function verdictCard(slot: ReturnType<typeof verdictSlots>[number], topic: string | undefined): HTMLElement {
  const card = el("article", `card verdict ${slot.verdict === null ? "pending" : slot.verdict.vote}`);
  card.append(el("h3", undefined, slot.member.label), el("p", "vendor", `${slot.member.vendor} · ${slot.member.model}`));
  if (slot.verdict === null) { card.append(el("p", "vote-line pending", "Deciding…")); return card; }
  card.append(el("p", `vote-line ${slot.verdict.vote}`, slot.verdict.vote === "yes" ? "Yes" : "No"));
  const reasons = el("ul", "reasons"); for (const reason of slot.verdict.reasons.slice(0, 3)) reasons.append(el("li", undefined, reasonText(reason)));
  card.append(reasons);
  if (topic !== undefined) { const refs = el("p", "refs muted"); refs.append(link("verdict on HashScan", links.topicMessage(topic, slot.verdict.sequence))); card.append(refs); }
  return card;
}

function meter(signatures: number): HTMLElement {
  const wrap = el("div", "meter"); wrap.setAttribute("role", "img"); wrap.setAttribute("aria-label", `${signatures} of 2 signatures`);
  const bar = el("div", "meter-bar"); for (let index = 0; index < 2; index += 1) bar.append(el("span", `meter-seg${index < signatures ? " on" : ""}`));
  wrap.append(bar, el("span", "meter-label", `${Math.min(signatures, 2)}/2 signatures`)); return wrap;
}

/** The discussion and outcome panel: waiting -> deliberating -> a final state, for the pitch in the address bar. */
export function renderPitch(panel: HTMLElement, pitch: RoomPitch | null, context: PitchContext, note?: string): void {
  panel.replaceChildren();
  if (pitch === null) { if (note !== undefined) panel.append(el("h2", undefined, "Your pitch"), el("p", "muted", note)); return; }
  const final = isFinal(pitch.state);
  panel.append(el("h2", undefined, "Your pitch"));
  const head = el("div", `headline ${pitch.state}`); head.append(el("h3", undefined, outcomeHeadline[pitch.state]), el("p", undefined, outcomeDetail[pitch.state])); panel.append(head);
  const quote = el("blockquote", "thesis"); quote.append(el("p", "thesis-meta", `${formatHbar(pitch.amountTinybar)} HBAR into ${pitch.target} · from ${pitch.payer}`), el("p", undefined, pitch.thesis)); panel.append(quote);
  if (pitch.proposed && context.committee?.committee !== undefined) {
    const topic = context.committee.committee.topics.verdicts; const grid = el("div", "grid cards");
    for (const slot of verdictSlots(context.committee.committee.members, pitch.verdicts)) grid.append(verdictCard(slot, topic));
    panel.append(grid, meter(pitch.signatures));
  }
  if (pitch.state === "deliberating" && pitch.expirationSec !== undefined) { const left = el("p", "countdown"); left.append("Expires in ", el("strong", undefined, formatDuration(pitch.expirationSec - context.nowMs / 1000))); left.querySelector("strong")!.setAttribute("data-expires", String(pitch.expirationSec)); panel.append(left); }
  const refs = el("p", "refs muted");
  if (pitch.scheduleId !== undefined) refs.append(link("schedule", links.schedule(pitch.scheduleId)));
  if (pitch.executedTimestamp !== undefined) refs.append(" · ", link(pitch.state === "executed" ? "scheduled transaction (CONTRACTCALL SUCCESS)" : "scheduled transaction", links.transaction(pitch.executedTimestamp)));
  if (pitch.outcome !== undefined && pitch.state !== "executed") refs.append(` · result ${pitch.outcome}`);
  if (refs.childNodes.length > 0) panel.append(refs);
  if (final) { const again = el("button", "secondary", "Pitch again"); again.type = "button"; again.onclick = context.onAgain; panel.append(again); }
}

/** Updates countdown text in place without rebuilding the panel. */
export function tickCountdowns(root: ParentNode, nowMs: number): void {
  for (const node of root.querySelectorAll<HTMLElement>("[data-expires]")) node.textContent = formatDuration(Number(node.dataset.expires) - nowMs / 1000);
}

export function renderFeed(panel: HTMLElement, pitches: RoomPitch[], selected: string | null, onOpen: (pitchId: string) => void): void {
  panel.replaceChildren(el("h2", undefined, "Proposed pitches"));
  if (pitches.length === 0) { panel.append(el("p", "muted", "Nothing has reached the committee yet. Be the first.")); return; }
  const grid = el("div", "grid cards");
  for (const pitch of pitches) {
    const card = el("button", `card feed-card${pitch.pitchId === selected ? " selected" : ""}`); card.type = "button";
    card.append(el("span", `badge ${pitch.state}`, outcomeHeadline[pitch.state]), el("span", "feed-title", `${formatHbar(pitch.amountTinybar)} HBAR into ${pitch.target}`), el("span", "feed-thesis", pitch.thesis));
    card.onclick = () => onOpen(pitch.pitchId); grid.append(card);
  }
  panel.append(grid);
}

export function renderAccount(shell: Shell, account: { accountId: string } | null): void {
  shell.account.replaceChildren();
  if (account === null) { shell.account.append(shell.getAccount, el("p", "muted hint", "One click: a small proof of work in your browser, then a funded testnet account.")); return; }
  const line = el("p", "account-line"); line.append("Account ", link(account.accountId, links.account(account.accountId)), el("span", "muted", " · testnet key stored in this browser"));
  shell.account.append(line);
}
