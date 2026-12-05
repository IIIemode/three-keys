import type { RoomPitch, RoomSnapshot } from "@three-keys/application";
import { buildPitch } from "@three-keys/domain";
import { isFinal, newPoll, pitchAttemptFor, type PitchAttempt, payerAllowance, pitchesLeftText, pitchNote, pitchTitle, pollFailed, pollIsStale, pollSucceeded, roomGate, thesisExample, exampleForForm, type AppliedExample, type FeedFilter, type PollState, type SubmittedPitch } from "./client/logic.js";
import { buildShell, renderAccount, renderCommittee, renderCounters, renderFeed, renderLimits, renderMarket, renderPitch, renderPitchesLeft, renderStale, tickCountdowns, tickRelative } from "./client/render.js";
import { api, createAccount, loadVisitor, signAndRelay, type Visitor } from "./client/visitor.js";
import { keepGlued } from "./client/typography.js";
import type { CommitteeView, StatsView } from "./views.js";

const shell = buildShell(document.querySelector<HTMLElement>("#app")!);
keepGlued(shell.root);
/** `pitchAnswered`: the server has answered (found or 404) for the current `pitchId` at least once. */
const state: { committee: CommitteeView | null; room: RoomSnapshot | null; stats: StatsView | null; visitor: Visitor | null; pitchId: string | null; pitch: RoomPitch | null; pitchAnswered: boolean; submitting: boolean; offsetMs: number; submitted: SubmittedPitch | null; attempt: PitchAttempt | null } = {
  committee: null, room: null, stats: null, visitor: loadVisitor(), pitchId: new URL(location.href).searchParams.get("pitch"), pitch: null, pitchAnswered: false, submitting: false, offsetMs: 0, submitted: null, attempt: null,
};
const nowMs = (): number => Date.now() + state.offsetMs;
/** The pitch list's filter and visible row count live here, not in the DOM, so a poll redraw keeps them. */
const feedView: { filter: FeedFilter; rows: number } = { filter: "all", rows: 10 };

/** Panels redraw only when their data changed; the form is never rebuilt. */
const drawn = new Map<string, string>();
function draw(key: string, data: unknown, paint: () => void): void { const next = JSON.stringify(data); if (drawn.get(key) === next) return; drawn.set(key, next); paint(); }

function say(text: string, tone: "muted" | "error" | "ok" = "muted"): void { shell.status.textContent = text; shell.status.className = `status ${tone}`; }

function syncForm(): void {
  const gate = roomGate(state.committee, state.room, nowMs());
  shell.gate.hidden = gate === null; shell.gate.textContent = gate ?? "";
  const max = state.room?.limits.maxProposalsPerPayerPerDay;
  const now = nowMs();
  const allowance = state.visitor === null || state.room === null || max === undefined ? null : payerAllowance(state.room.pitches, state.visitor.accountId, now, max);
  const text = allowance === null ? null : pitchesLeftText(allowance, max!, now);
  draw("left", { text }, () => renderPitchesLeft(shell, text, allowance?.left === 0));
  shell.send.disabled = state.submitting || state.visitor === null || gate !== null || allowance?.left === 0;
  shell.send.textContent = state.submitting ? "Sending…" : "Submit signed pitch";
  if (state.visitor === null && gate === null && !state.submitting && shell.status.textContent === "") say("Get a testnet account first, then submit.");
}

const currentPitchTitle = (): string => pitchTitle({ pitchId: state.pitchId, payer: state.pitch?.payer ?? null, visitorAccountId: state.visitor?.accountId ?? null, submitted: state.submitted });
function paintPitch(): void {
  const note = pitchNote({ pitchId: state.pitchId, found: state.pitch !== null, answered: state.pitchAnswered, roomAsOf: state.room?.asOf ?? null, submitted: state.submitted, nowMs: Date.now() });
  const skipped = state.pitch?.state === "notProposed" ? state.room : null; const title = currentPitchTitle();
  draw("pitch", { pitch: state.pitch, note, title, committee: state.committee?.asOf, id: state.pitchId, skipped: skipped === null ? null : { limits: skipped.limits, pitches: skipped.pitches } }, () => renderPitch(shell.discussion, state.pitchId === null ? null : state.pitch, { committee: state.committee, nowMs: nowMs(), onAgain: pitchAgain, room: skipped, title }, note));
}

function openPitch(pitchId: string | null): void {
  state.pitchId = pitchId; state.pitch = null; state.pitchAnswered = false; drawn.delete("pitch");
  history.replaceState(null, "", pitchId === null ? location.pathname : `?pitch=${encodeURIComponent(pitchId)}`);
  paintPitch(); if (pitchId !== null) { void refreshPitch(); shell.discussion.scrollIntoView({ block: "start", behavior: "smooth" }); }
  drawn.delete("feed"); if (state.room !== null) paintFeed();
}
function paintAccount(): void {
  const limits = state.committee?.accountLimits ?? null;
  draw("account", { account: state.visitor?.accountId ?? null, limits }, () => renderAccount(shell, state.visitor, limits));
}
function pitchAgain(): void { openPitch(null); say("Ready for another pitch."); shell.thesis.focus(); }

function paintFeed(): void {
  draw("feed", { pitches: state.room?.pitches, selected: state.pitchId, view: feedView }, () => renderFeed(shell.feed, state.room?.pitches ?? [], state.pitchId, (id) => openPitch(id), {
    ...feedView, nowMs: nowMs(),
    onFilter: (filter) => { feedView.filter = filter; feedView.rows = 10; paintFeed(); },
    onMore: () => { feedView.rows += 10; paintFeed(); },
  }));
}

async function refreshCommittee(): Promise<void> {
  const [committee, time] = await Promise.all([api<CommitteeView>("/api/committee"), api<{ serverTimeMs: number }>("/api/time")]);
  state.committee = committee; state.offsetMs = time.serverTimeMs - Date.now();
  draw("committee", { ...committee, limits: null }, () => { renderCommittee(shell, committee, { nowMs: nowMs(), onOpenPitch: openPitch }); renderMarket(shell, committee); });
  const min = Number(committee.pitchRange.minTinybar) / 1e8; const max = Number(committee.pitchRange.maxTinybar) / 1e8; shell.amount.min = String(min); shell.amount.max = String(max);
  paintAccount(); syncForm(); paintPitch();
}
async function refreshRoom(): Promise<void> {
  const [room, stats] = await Promise.all([api<RoomSnapshot>("/api/room"), api<StatsView>("/api/stats")]);
  state.room = room; state.stats = stats;
  draw("limits", room.limits, () => renderLimits(shell, room.limits, nowMs())); draw("counters", stats, () => renderCounters(shell, stats)); paintFeed(); syncForm(); paintPitch();
}
async function refreshPitch(): Promise<void> {
  const id = state.pitchId; if (id === null || (state.pitch !== null && isFinal(state.pitch.state))) return;
  try { const pitch = await api<RoomPitch>(`/api/pitch/${encodeURIComponent(id)}`); if (state.pitchId === id) { state.pitch = pitch; state.pitchAnswered = true; } }
  catch (cause) { if (!(cause instanceof Error && cause.message === "pitch not found")) throw cause; if (state.pitchId === id) { state.pitch = null; state.pitchAnswered = true; } }
  paintPitch();
}

const syncCount = (): void => { shell.count.textContent = `${Array.from(shell.thesis.value).length}/500`; };
shell.thesis.addEventListener("input", syncCount);
let appliedExample: AppliedExample | null = null;
for (const { kind, button } of shell.examples) button.addEventListener("click", () => {
  appliedExample = { kind, text: thesisExample(kind, shell.amount.value, shell.target.value as "USDC" | "SAUCE") };
  shell.thesis.value = appliedExample.text; syncCount(); shell.thesis.focus();
});
const followForm = (): void => {
  const next = exampleForForm(shell.thesis.value, appliedExample, shell.amount.value, shell.target.value as "USDC" | "SAUCE");
  if (next === null) return;
  appliedExample = next; shell.thesis.value = next.text; syncCount();
};
shell.target.addEventListener("change", followForm);
shell.amount.addEventListener("input", followForm);
shell.getAccount.addEventListener("click", async () => {
  shell.getAccount.disabled = true; shell.pow.hidden = false; shell.pow.value = 0; say("Creating a key in this browser and solving a small proof of work…");
  try {
    state.visitor = await createAccount((attempts, expected) => { shell.pow.value = Math.min(0.95, attempts / expected); say(`Solving proof of work: ${attempts.toLocaleString()} attempts (about ${expected.toLocaleString()} expected)`); }, { onSettling: () => say("Account creation still settling - retrying") });
    paintAccount(); paintPitch(); say("Account ready. Write your pitch.", "ok");
  } catch (cause) { say(cause instanceof Error ? cause.message : "Could not create an account", "error"); }
  finally { shell.getAccount.disabled = false; shell.pow.hidden = true; syncForm(); }
});
shell.form.addEventListener("submit", async (event) => {
  event.preventDefault(); const visitor = state.visitor; const topic = state.committee?.committee?.topics.requests;
  if (visitor === null || topic === undefined || state.submitting || roomGate(state.committee, state.room, nowMs()) !== null) return;
  state.submitting = true; syncForm(); say("Signing in your browser and relaying…");
  try {
    state.attempt = pitchAttemptFor(state.attempt, JSON.stringify([shell.target.value, shell.amount.value, shell.thesis.value]), () => `pitch-${crypto.randomUUID().replace(/-/g, "")}`);
    const pitch = buildPitch(shell.target.value as "USDC" | "SAUCE", shell.amount.value, shell.thesis.value, state.attempt.pitchId);
    const range = state.committee!.pitchRange; const amount = BigInt(pitch.action.amountTinybar);
    if (amount < BigInt(range.minTinybar) || amount > BigInt(range.maxTinybar)) throw new Error(`Amount must be between ${Number(range.minTinybar) / 1e8} and ${Number(range.maxTinybar) / 1e8} HBAR.`);
    const result = await signAndRelay(visitor, topic, JSON.stringify(pitch));
    state.attempt = null; state.submitted = { pitchId: pitch.pitchId, sequence: result.sequence, at: Date.now() }; shell.thesis.value = ""; syncCount();
    say(`Submitted as HCS sequence ${result.sequence}. The proposer opens a schedule within seconds.`, "ok"); openPitch(pitch.pitchId);
  } catch (cause) { say(cause instanceof Error ? cause.message : "Submission failed", "error"); }
  finally { state.submitting = false; syncForm(); }
});

/** Each cycle runs alone: a slow response never stacks another request behind it. Its freshness is tracked, so a failing or silent poll marks its panels instead of leaving old data looking live. */
const startedAtMs = Date.now();
const polls: Record<"committee" | "room" | "pitch", PollState> = { committee: newPoll(30_000, startedAtMs), room: newPoll(5_000, startedAtMs), pitch: newPoll(2_000, startedAtMs) };
function paintStale(): void {
  const at = Date.now();
  renderStale(shell.stale.committee, "Committee and market", pollIsStale(polls.committee, at));
  renderStale(shell.stale.room, "Limits, counters and feed", pollIsStale(polls.room, at));
  renderStale(shell.stale.pitch, currentPitchTitle(), state.pitchId !== null && pollIsStale(polls.pitch, at));
}
function every(key: keyof typeof polls, cycle: () => Promise<void>): void {
  let running = false;
  const run = async (): Promise<void> => {
    if (running) return; running = true;
    try { await cycle(); polls[key] = pollSucceeded(polls[key], Date.now()); }
    catch (cause) { polls[key] = pollFailed(polls[key], cause instanceof Error ? cause.message : "request failed"); }
    finally { running = false; paintStale(); }
  };
  void run(); setInterval(() => void run(), polls[key].intervalMs);
}
paintAccount(); renderLimits(shell, null, nowMs()); renderCounters(shell, null); syncForm(); paintPitch();
every("committee", refreshCommittee); every("room", refreshRoom); every("pitch", refreshPitch);
setInterval(() => { tickCountdowns(shell.discussion, nowMs()); tickRelative(shell.root, nowMs()); syncForm(); paintStale(); }, 1_000);
