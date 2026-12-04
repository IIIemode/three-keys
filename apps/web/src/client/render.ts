import type { RoomPitch, RoomSnapshot } from "@three-keys/application";
import type { AccountLimits, CommitteeView, MemberView, StatsView } from "../views.js";
import { chipLabel, clock, committeeRole, feedFilters, feedLayout, formatDuration, formatHbar, isFinal, lastVerdictText, links, localDateTime, outcomeDetail, outcomeHeadline, parseLastVerdict, reasonText, relativeTime, roleBlurb, shortState, skipDetail, sponsorLimitsText, thesisButtons, verdictSlots, votesText, type FeedFilter, type ThesisKind } from "./logic.js";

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
  left: HTMLElement; examples: Array<{ kind: ThesisKind; button: HTMLButtonElement }>;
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
  const thesis = el("textarea"); thesis.id = "thesis"; thesis.rows = 5; thesis.maxLength = 500; thesis.placeholder = "Example: move 1 HBAR into USDC to cut the treasury's exposure to HBAR price swings - small size, peg inside the guard.";
  const count = el("span", "muted counter", "0/500");
  const left = el("p", "muted hint"); left.hidden = true;
  const examples = thesisButtons.map(({ kind, label }) => { const button = el("button", "secondary small", label); button.type = "button"; button.dataset.example = kind; return { kind, button }; });
  const tools = el("div", "thesis-tools"); const exampleRow = el("div", "examples"); exampleRow.setAttribute("role", "group"); exampleRow.setAttribute("aria-label", "Thesis examples"); exampleRow.append(...examples.map((item) => item.button)); tools.append(exampleRow, count); const gate = el("p", "notice"); gate.hidden = true; const status = el("p", "status muted"); status.setAttribute("role", "status");
  const send = el("button", "primary", "Submit signed pitch"); send.type = "submit"; send.disabled = true;
  const field = (label: string, id: string, input: HTMLElement, extra?: Node): HTMLElement => { const wrap = el("div", "field"); const name = el("label", undefined, label); name.htmlFor = id; wrap.append(name, input); if (extra !== undefined) wrap.append(extra); return wrap; };
  const pair = el("div", "pair"); pair.append(field("Amount (HBAR, 1-2)", "amount", amount), field("Swap into", "target", target));
  form.append(el("h2", undefined, "Pitch the committee"), el("p", "muted", "No wallet needed. A testnet account is created for you; its private key never leaves this browser, and the server only relays bytes you already signed and cannot alter them."), account, left, pow, pair, field("Thesis", "thesis", thesis, tools), gate, send, status);
  account.append(getAccount);

  const discussion = el("section", "discussion"); const feed = el("section", "feed");
  const split = el("div", "split"); const side = el("div", "side"); side.append(limits, counters); split.append(form, side);
  const notice = (): HTMLElement => { const node = el("p", "notice stale"); node.hidden = true; node.setAttribute("role", "status"); return node; };
  const stale = { committee: notice(), room: notice(), pitch: notice() };
  root.append(header, linkRow, stale.committee, committee, market, stale.room, split, stale.pitch, discussion, feed);
  mount.replaceChildren(root);
  return { root, committee, market, limits, counters, account, gate, status, pow, form, amount, target, thesis, count, send, getAccount, left, examples, discussion, feed, links: linkRow, stale };
}

export function renderLinks(shell: Shell, view: CommitteeView): void {
  shell.links.replaceChildren();
  if (view.committee === undefined) return;
  const { topics, treasuryAccountId } = view.committee;
  shell.links.append("Verify on HashScan: ", link("treasury", links.account(treasuryAccountId)), " · ", link("requests", links.topic(topics.requests)), " · ", link("proposals", links.topic(topics.proposals)), " · ", link("verdicts", links.topic(topics.verdicts)));
  if (topics.heartbeats !== undefined) shell.links.append(" · ", link("heartbeats", links.topic(topics.heartbeats)));
}

export type CommitteeOptions = { nowMs?: number; onOpenPitch?: (pitchId: string) => void };

/** The last verdict as a colored chip that opens its pitch; text that is not the agents' JSON keeps being shown as it is. */
function verdictLine(member: MemberView, options: CommitteeOptions): HTMLElement {
  if (member.lastVerdict === undefined) return el("p", "verdict-line muted", "No verdict published to ENS yet");
  const chip = parseLastVerdict(member.lastVerdict);
  if (chip === null) return el("p", "verdict-line muted", `Last verdict: ${lastVerdictText(member.lastVerdict)}`);
  const nowMs = options.nowMs ?? Date.now();
  const node = el("a", `chip ${chip.vote}`, chipLabel(chip, nowMs)); node.href = `?pitch=${encodeURIComponent(chip.pitchId)}`;
  if (chip.atMs !== null) { node.title = localDateTime(chip.atMs); node.dataset.relAt = String(chip.atMs); node.dataset.relPrefix = chip.vote === "yes" ? "Yes" : "No"; }
  node.addEventListener("click", (event) => {
    if (options.onOpenPitch === undefined || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault(); options.onOpenPitch(chip.pitchId);
  });
  const wrap = el("p", "verdict-line"); wrap.append(node); return wrap;
}

function memberCard(member: MemberView, index: number, options: CommitteeOptions): HTMLElement {
  const card = el("article", "card member");
  const role = committeeRole(member.agentContext); const blurb = roleBlurb(role);
  card.append(el("h3", "role", role ?? member.name));
  if (role !== null) card.append(el("p", "ens-name muted", member.name));
  card.append(el("p", "vendor", `${member.vendor} · ${member.model}`));
  if (blurb !== null) card.append(el("p", "blurb", blurb));
  const prompt = el("details", "prompt"); prompt.dataset.slot = String(index); prompt.append(el("summary", undefined, "Show prompt (from ENS)"), el("p", "persona", member.agentContext));
  card.append(prompt, verdictLine(member, options));
  const refs = el("p", "refs muted"); refs.append(link("ENS", links.ens(member.name)), " · ", link("Hedera account", links.account(member.hederaAccount)));
  if (member.resolver !== undefined) refs.append(" · ", link("resolver", links.resolver(member.resolver)));
  card.append(refs); return card;
}

export function renderCommittee(shell: Shell, view: CommitteeView, options: CommitteeOptions = {}): void {
  const opened = new Set([...shell.committee.querySelectorAll<HTMLElement>("details[open]")].map((node) => node.dataset.slot));
  const grid = el("div", "grid cards");
  if (view.committee === undefined) grid.append(el("p", "error", `Committee not available: ${view.reason}`));
  else if (!view.ready) { grid.append(el("p", "error", `The room is refusing pitches: ${view.reason}`)); view.committee.members.forEach((member, index) => grid.append(memberCard(member, index, options))); }
  else view.committee.members.forEach((member, index) => grid.append(memberCard(member, index, options)));
  for (const node of grid.querySelectorAll<HTMLDetailsElement>("details")) node.open = opened.has(node.dataset.slot);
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

/** `title` comes from `pitchTitle`; without one the panel uses the neutral "Pitch". */
export type PitchContext = { committee: CommitteeView | null; nowMs: number; onAgain: () => void; room?: RoomSnapshot | null; title?: string };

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
  const title = context.title ?? "Pitch";
  if (pitch === null) { if (note !== undefined) panel.append(el("h2", undefined, title), el("p", "muted", note)); return; }
  const final = isFinal(pitch.state);
  panel.append(el("h2", undefined, title));
  const head = el("div", `headline ${pitch.state}`); head.append(el("h3", undefined, outcomeHeadline[pitch.state]), el("p", undefined, pitch.state === "notProposed" ? skipDetail(pitch, { room: context.room ?? null, range: context.committee?.pitchRange ?? null, nowMs: context.nowMs }) : outcomeDetail[pitch.state])); panel.append(head);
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

/** Updates relative times ("12 min ago") in place, so a chip or row never waits for the next data change to age. */
export function tickRelative(root: ParentNode, nowMs: number): void {
  for (const node of root.querySelectorAll<HTMLElement>("[data-rel-at]")) {
    const time = relativeTime(Number(node.dataset.relAt), nowMs); const next = node.dataset.relPrefix === undefined ? time : `${node.dataset.relPrefix} \u00B7 ${time}`;
    if ((node.textContent ?? "").replace(/\u00A0/g, " ") !== next) node.textContent = next;
  }
}

export type FeedOptions = { filter?: FeedFilter; rows?: number; nowMs?: number; onFilter?: (filter: FeedFilter) => void; onMore?: () => void };
const emptyFilterText: Record<FeedFilter, string> = { all: "Nothing has reached the committee yet. Be the first.", executed: "No executed pitches yet.", rejected: "No rejected pitches yet.", other: "No other pitches yet." };

function feedCard(pitch: RoomPitch, selected: string | null, onOpen: (pitchId: string) => void, open: boolean): HTMLElement {
  const card = el("button", `card feed-card${pitch.pitchId === selected ? " selected" : ""}`); card.type = "button";
  const badge = el("span", `badge ${pitch.state}`, outcomeHeadline[pitch.state]);
  if (open) { const badges = el("span", "badges"); badges.append(badge, el("span", "badge open-now", "Open now")); card.append(badges); } else card.append(badge);
  card.append(el("span", "feed-title", `${formatHbar(pitch.amountTinybar)} HBAR into ${pitch.target}`), el("span", "feed-thesis", pitch.thesis));
  card.onclick = () => onOpen(pitch.pitchId); return card;
}

function feedRow(pitch: RoomPitch, selected: string | null, onOpen: (pitchId: string) => void, nowMs: number): HTMLElement {
  const node = el("button", `feed-row${pitch.pitchId === selected ? " selected" : ""}`); node.type = "button";
  const at = (pitch.createdAtSec ?? pitch.requestedAtSec) * 1000; const time = el("span", "feed-time muted", relativeTime(at, nowMs)); time.dataset.relAt = String(at);
  node.append(el("span", `badge ${pitch.state}`, shortState[pitch.state]), el("span", "feed-title", `${formatHbar(pitch.amountTinybar)} HBAR into ${pitch.target}`), el("span", "feed-votes muted", votesText(pitch)), time);
  node.onclick = () => onOpen(pitch.pitchId); return node;
}

/** Pitches, newest first: the open one pinned, five full cards, then compact rows behind "Show more". Filter and row count belong to the caller, so a poll redraw keeps them. */
export function renderFeed(panel: HTMLElement, pitches: RoomPitch[], selected: string | null, onOpen: (pitchId: string) => void, options: FeedOptions = {}): void {
  const filter = options.filter ?? "all"; const nowMs = options.nowMs ?? Date.now();
  const focused = panel.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
  panel.replaceChildren(el("h2", undefined, "Pitches"));
  if (pitches.length === 0) { panel.append(el("p", "muted", emptyFilterText.all)); return; }
  const bar = el("div", "filters"); bar.setAttribute("role", "group"); bar.setAttribute("aria-label", "Filter pitches");
  for (const item of feedFilters) {
    const button = el("button", "secondary small", item.label); button.type = "button"; button.dataset.key = `filter-${item.filter}`; button.setAttribute("aria-pressed", String(item.filter === filter));
    button.onclick = () => options.onFilter?.(item.filter); bar.append(button);
  }
  panel.append(bar);
  const layout = feedLayout(pitches, filter, options.rows ?? 10);
  /* The pinned card shares the grid with the newest cards, so together they fill one row (feedLayout keeps the total at FULL_CARDS). */
  if (layout.pinned !== null || layout.cards.length > 0) {
    const grid = el("div", "grid cards");
    if (layout.pinned !== null) { const card = feedCard(layout.pinned, selected, onOpen, true); card.classList.add("pinned"); grid.append(card); }
    for (const pitch of layout.cards) grid.append(feedCard(pitch, selected, onOpen, false));
    panel.append(grid);
  }
  if (layout.cards.length === 0 && layout.rows.length === 0) panel.append(el("p", "muted", emptyFilterText[filter]));
  if (layout.rows.length > 0) { const list = el("div", "feed-rows"); for (const pitch of layout.rows) list.append(feedRow(pitch, selected, onOpen, nowMs)); panel.append(list); }
  if (layout.hiddenRows > 0) { const more = el("button", "secondary small more", "Show more"); more.type = "button"; more.dataset.key = "more"; more.onclick = () => options.onMore?.(); panel.append(more); }
  if (focused !== undefined) [...panel.querySelectorAll<HTMLElement>("[data-key]")].find((node) => node.dataset.key === focused)?.focus();
}

/** The line under the account about this account's daily pitch allowance; hidden without an account or before the room loads. */
export function renderPitchesLeft(shell: Shell, text: string | null, exhausted: boolean): void {
  shell.left.hidden = text === null; shell.left.textContent = text ?? ""; shell.left.className = exhausted ? "hint warn" : "muted hint";
}

/** Without an account: the button, what it does and the sponsor's quotas once the committee view has delivered them. */
export function renderAccount(shell: Shell, account: { accountId: string } | null, limits: AccountLimits | null = null): void {
  shell.account.replaceChildren();
  if (account === null) {
    shell.account.append(shell.getAccount, el("p", "muted hint", "One click: a small proof of work in your browser, then a funded testnet account."));
    if (limits !== null) shell.account.append(el("p", "muted hint sponsor-limits", sponsorLimitsText(limits)));
    return;
  }
  const line = el("p", "account-line"); line.append("Account ", link(account.accountId, links.account(account.accountId)), el("span", "muted", " · testnet key stored in this browser"));
  shell.account.append(line);
}
