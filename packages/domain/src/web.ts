import { sha256 } from "@noble/hashes/sha2.js";
import { RESERVATION_GRACE_SEC, reservationHeld } from "./policy.js";

type ParsedIp = { bits: 32 | 128; value: bigint };

function parseIpv4(ip: string): bigint | null {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (parts === null) return null;
  let value = 0n;
  for (const part of parts.slice(1)) { if (Number(part) > 255) return null; value = (value << 8n) | BigInt(part); }
  return value;
}

function parseIpv6(ip: string): bigint | null {
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const groups = (text: string): string[] | null => text === "" ? [] : text.split(":").every((group) => /^[0-9a-f]{1,4}$/i.test(group)) ? text.split(":") : null;
  const head = groups(halves[0]!); const tail = halves.length === 2 ? groups(halves[1]!) : [];
  if (head === null || tail === null) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  let value = 0n;
  for (const group of [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail]) value = (value << 16n) | BigInt(`0x${group}`);
  return value;
}

/** IPv4-mapped IPv6 addresses are the same client as the embedded IPv4 address. */
export function parseIp(raw: string): ParsedIp | null {
  const ip = raw.trim().replace(/^\[|\]$/g, "").replace(/^::ffff:(?=\d+\.)/i, "");
  if (!ip.includes(":")) { const value = parseIpv4(ip); return value === null ? null : { bits: 32, value }; }
  const value = parseIpv6(ip);
  return value === null ? null : { bits: 128, value };
}

export function ipInCidr(address: string, cidr: string): boolean {
  const [network, length] = cidr.split("/");
  const ip = parseIp(address); const net = parseIp(network ?? "");
  if (ip === null || net === null || ip.bits !== net.bits) return false;
  const prefix = length === undefined ? ip.bits : Number(length);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > ip.bits) return false;
  const shift = BigInt(ip.bits - prefix);
  return ip.value >> shift === net.value >> shift;
}

const privateRanges = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "::1/128", "fc00::/7", "fe80::/10"];

/** The client behind trusted proxies: the rightmost forwarded hop that is not itself a trusted proxy. */
export function clientAddress(remote: string | undefined, forwardedFor: string | undefined, trustedProxies: readonly string[]): string | null {
  if (remote === undefined || parseIp(remote) === null) return null;
  const trusted = (address: string): boolean => trustedProxies.some((cidr) => ipInCidr(address, cidr));
  if (!trusted(remote) || forwardedFor === undefined) return remote;
  const hops = forwardedFor.split(",").map((hop) => hop.trim()).filter(Boolean);
  for (let index = hops.length - 1; index >= 0; index -= 1) {
    const hop = hops[index]!;
    if (parseIp(hop) === null) return remote;
    if (!trusted(hop)) return hop;
  }
  return remote;
}

/**
 * The address a faucet quota is charged to. IPv4 is the address, IPv6 its /64. Loopback, private and
 * explicitly exempt (proxy) addresses carry no per-IP quota: docker may hide real clients behind its gateway.
 */
export function ipLimitKey(address: string | null, exempt: readonly string[] = []): string | null {
  if (address === null) return null;
  const ip = parseIp(address);
  if (ip === null || [...privateRanges, ...exempt].some((cidr) => ipInCidr(address, cidr))) return null;
  if (ip.bits === 32) return [24n, 16n, 8n, 0n].map((shift) => String((ip.value >> shift) & 255n)).join(".");
  const groups = Array.from({ length: 4 }, (_, index) => ((ip.value >> BigInt(112 - 16 * index)) & 0xffffn).toString(16).padStart(4, "0"));
  return `${groups.join(":")}::/64`;
}

export function inWindow(values: readonly number[], windowMs: number, nowMs: number): number[] {
  return values.filter((at) => Number.isSafeInteger(at) && at > nowMs - windowMs && at <= nowMs);
}

export function leadingZeroBits(bytes: Uint8Array): number {
  let bits = 0;
  for (const byte of bytes) {
    if (byte === 0) { bits += 8; continue; }
    return bits + Math.clz32(byte) - 24;
  }
  return bits;
}

/** Kept pure so browser and server test exactly the same proof. */
export function validPow(salt: string, publicKey: string, nonce: string, bits: number): boolean {
  if (!Number.isSafeInteger(bits) || bits < 0 || bits > 256 || nonce.length > 128) return false;
  return leadingZeroBits(sha256(new TextEncoder().encode(`${salt}:${publicKey}:${nonce}`))) >= bits;
}

export type PitchRoomState = "waiting" | "deliberating" | "settling" | "executed" | "swapFailed" | "rejecting" | "rejected" | "expired" | "notProposed";

/** `rejecting` (two agents said no) is open: only the mirror node's `schedule.deleted` makes it `rejected`. */
export function isTerminalState(state: PitchRoomState): boolean {
  return state === "executed" || state === "swapFailed" || state === "rejected" || state === "expired" || state === "notProposed";
}

/** A request the proposer never picked up: it drops over-limit or policy-failing requests without saying why. */
export function requestState(requestAtSec: number, proposed: boolean, nowMs: number, maxRequestAgeSec: number): PitchRoomState {
  if (proposed) return "deliberating";
  return Math.floor(nowMs / 1000) - requestAtSec > maxRequestAgeSec + 60 ? "notProposed" : "waiting";
}

/**
 * One proposed schedule as the panel counts it against the treasury cap.
 * `committed`: the schedule claims the cap at all - every proposed schedule with a known `expirationSec` (whatever its display
 * state), and an open one of unknown expiry; a final one of unknown expiry claims nothing. A claim with a known expiry holds while
 * `reservationHeld(expirationSec, now)`; one of unknown expiry holds with no known end.
 * `executedAtSec`: a swap whose success debit may still be on its way; it stays counted until the debit list reaches this second.
 */
export type ProposedSchedule = { atMs: number; amountTinybar: bigint; committed: boolean; expirationSec?: number; executedAtSec?: number };
/** `maxRequestAgeSec` is the proposer's: a request it has not opened within that many seconds is dropped as stale. */
export type RoomLimitConfig = { maxSchedulesPerHour: number; maxSchedulesPerDay: number; maxProposalsPerPayerPerDay: number; dailyCapTinybar: bigint; minPitchTinybar: bigint; maxPitchTinybar: bigint; maxRequestAgeSec: number };
/** `nextSlotAtMs` is a lower bound (null: nothing blocks now), never a promise: a request sent before it waits in the proposer's queue and is dropped after `maxRequestAgeSec` if the limit still holds. */
export type RoomLimits = { schedulesLastHour: number; maxSchedulesPerHour: number; schedulesToday: number; maxSchedulesPerDay: number; maxProposalsPerPayerPerDay: number; treasurySpentTodayTinybar: string; dailyCapTinybar: string; nextSlotAtMs: number | null; maxRequestAgeSec: number };

const HOUR = 3_600_000; const DAY = 86_400_000;

export type TreasuryDebit = { atSec: number; tinybar: bigint };

/**
 * Proposer limits seen from the public side. The treasury cap is spent as every treasury debit of the last 24 h on the mirror
 * node (swap value plus the fees of executing it), plus the value of every proposed schedule held by `reservationHeld` - the one
 * rule the proposer (`proposer.ts:186`, the `outstanding` sum) and the agents (`FileOutstanding`) share - whatever the schedule's
 * display state (`expired`, `rejected`, `swapFailed`, `executed` or open). The panel never asks which states the others still
 * hold: the proposer drops a schedule it marks `expired` (at expiry + 30..60 s) and an agent holds only a final yes until
 * expiry + 60 s, so holding every proposed schedule through that same second is never less than either and can only overstate.
 * An executed swap counts twice for a while (its hold and its debit), exactly as the proposer counts it.
 * An executed schedule also stays counted past its hold while the debit list has not reached its execution second, and a
 * schedule of unknown expiry that is not final stays counted: a lagging or failed read can only overstate the spend.
 * The next slot walks the releases in time order (a hold the second after expiry + 60 s, a debit the second after it leaves the 24 h window) until
 * a minimum pitch fits under the cap. When it never fits, held value with no known release keeps the cap and the slot is
 * now + 24 h, the conservative bound: an open schedule of unknown expiry that executes debits now or later, and an executed
 * one whose debit the list has not shown yet frees its value within 24 h of its execution.
 */
export function roomLimits(schedules: readonly ProposedSchedule[], nowMs: number, config: RoomLimitConfig, debits: readonly TreasuryDebit[]): RoomLimits {
  const day = schedules.filter((item) => item.atMs > nowMs - DAY && item.atMs <= nowMs).sort((a, b) => a.atMs - b.atMs);
  const hour = day.filter((item) => item.atMs > nowMs - HOUR);
  const nowSec = Math.floor(nowMs / 1000);
  const window = debits.filter((debit) => debit.atSec >= nowSec - DAY / 1000);
  const latestDebitSec = debits.reduce((latest, debit) => Math.max(latest, debit.atSec), Number.NEGATIVE_INFINITY);
  const releases = window.map((debit) => ({ atMs: (debit.atSec + 1) * 1000 + DAY, tinybar: debit.tinybar }));
  let held = 0n;
  for (const item of day) {
    const awaitingDebit = item.executedAtSec !== undefined && item.executedAtSec > latestDebitSec;
    const holding = item.committed && (item.expirationSec === undefined || reservationHeld(BigInt(item.expirationSec), BigInt(nowSec)));
    if (!awaitingDebit && !holding) continue;
    held += item.amountTinybar;
    // Only a hold with a known end and no debit still due releases on its own; the rest stay for the fallback below.
    if (!awaitingDebit && item.expirationSec !== undefined) releases.push({ atMs: (item.expirationSec + RESERVATION_GRACE_SEC + 1) * 1000, tinybar: item.amountTinybar });
  }
  const spent = window.reduce((sum, debit) => sum + debit.tinybar, 0n) + held;
  const frees: number[] = [];
  if (hour.length >= config.maxSchedulesPerHour) frees.push(hour[hour.length - config.maxSchedulesPerHour]!.atMs + HOUR);
  if (day.length >= config.maxSchedulesPerDay) frees.push(day[day.length - config.maxSchedulesPerDay]!.atMs + DAY);
  if (spent + config.minPitchTinybar > config.dailyCapTinybar) {
    let left = spent; let at: number | null = null;
    for (const release of releases.sort((a, b) => a.atMs - b.atMs)) { left -= release.tinybar; at = release.atMs; if (left + config.minPitchTinybar <= config.dailyCapTinybar) break; }
    // Still over the cap with every release gone: held value with no known end keeps it, and frees no earlier than now + 24 h.
    frees.push(at !== null && left + config.minPitchTinybar <= config.dailyCapTinybar ? at : nowMs + DAY);
  }
  return { schedulesLastHour: hour.length, maxSchedulesPerHour: config.maxSchedulesPerHour, schedulesToday: day.length, maxSchedulesPerDay: config.maxSchedulesPerDay, maxProposalsPerPayerPerDay: config.maxProposalsPerPayerPerDay, treasurySpentTodayTinybar: spent.toString(), dailyCapTinybar: config.dailyCapTinybar.toString(), nextSlotAtMs: frees.length === 0 ? null : Math.max(...frees), maxRequestAgeSec: config.maxRequestAgeSec };
}

export type SkipReason = "payer budget" | "schedule budget" | "below minimum" | "per-pitch cap" | "other";
export type SkipRequest = { seq: number; payer: string; amountTinybar: bigint; atMs: number };
export type SkipProposal = { requestSeq: number; payer: string; createdAtMs: number };

/**
 * Why the proposer most likely skipped a request, from public data only. It repeats the proposer's checks in the proposer's order
 * (below minimum, per-pitch cap, the hourly and daily schedule budgets, the payer budget) with the same windows (`createdAtMs >= now - window`).
 * The proposer's own "now" is its tick time, which the web cannot see; the request's consensus time stands in for it, and only
 * proposals of earlier requests count, because the proposer works the topic in sequence order. The hourly limit makes the proposer wait,
 * not skip, so such a request ages out as stale: it reads as a schedule budget too. Anything the web cannot recompute (policy, quote,
 * treasury balance, an unsponsored payer, a duplicate pitchId) is "other".
 */
export function likelySkipReason(request: SkipRequest, proposals: readonly SkipProposal[], config: RoomLimitConfig): SkipReason {
  if (request.amountTinybar < config.minPitchTinybar) return "below minimum";
  if (request.amountTinybar > config.maxPitchTinybar) return "per-pitch cap";
  const earlier = proposals.filter((item) => item.requestSeq < request.seq);
  if (earlier.filter((item) => item.createdAtMs >= request.atMs - HOUR).length >= config.maxSchedulesPerHour) return "schedule budget";
  const since = request.atMs - DAY;
  if (earlier.filter((item) => item.createdAtMs >= since).length >= config.maxSchedulesPerDay) return "schedule budget";
  if (earlier.filter((item) => item.payer === request.payer && item.createdAtMs >= since).length >= config.maxProposalsPerPayerPerDay) return "payer budget";
  return "other";
}
