import { sha256 } from "@noble/hashes/sha2.js";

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

export type ProposedSchedule = { atMs: number; amountTinybar: bigint; committed: boolean; executedAtSec?: number };
export type RoomLimitConfig = { maxSchedulesPerHour: number; maxSchedulesPerDay: number; dailyCapTinybar: bigint; minPitchTinybar: bigint };
export type RoomLimits = { schedulesLastHour: number; maxSchedulesPerHour: number; schedulesToday: number; maxSchedulesPerDay: number; treasurySpentTodayTinybar: string; dailyCapTinybar: string; nextSlotAtMs: number | null };

const HOUR = 3_600_000; const DAY = 86_400_000;

export type TreasuryDebit = { atSec: number; tinybar: bigint };

/**
 * Proposer limits seen from the public side. The treasury cap is spent the way the policy counts it: every treasury debit
 * of the last 24 h on the mirror node (swap value plus the fees of executing it), plus the value of schedules still open.
 * The cap frees as those debits leave the 24 h window, so the next slot is timed by debit times, not schedule times.
 * An executed schedule stays in the open sum until the debit list reaches its execution second: a debit read that lags
 * the schedule read, or fails, can only overstate the spend, never understate it.
 */
export function roomLimits(schedules: readonly ProposedSchedule[], nowMs: number, config: RoomLimitConfig, debits: readonly TreasuryDebit[]): RoomLimits {
  const day = schedules.filter((item) => item.atMs > nowMs - DAY && item.atMs <= nowMs).sort((a, b) => a.atMs - b.atMs);
  const hour = day.filter((item) => item.atMs > nowMs - HOUR);
  const window = debits.filter((debit) => debit.atSec >= Math.floor(nowMs / 1000) - DAY / 1000).sort((a, b) => a.atSec - b.atSec);
  const latestDebitSec = debits.reduce((latest, debit) => Math.max(latest, debit.atSec), Number.NEGATIVE_INFINITY);
  const open = day.filter((item) => item.committed && (item.executedAtSec === undefined || item.executedAtSec > latestDebitSec)).reduce((sum, item) => sum + item.amountTinybar, 0n);
  const spent = window.reduce((sum, debit) => sum + debit.tinybar, 0n) + open;
  const frees: number[] = [];
  if (hour.length >= config.maxSchedulesPerHour) frees.push(hour[hour.length - config.maxSchedulesPerHour]!.atMs + HOUR);
  if (day.length >= config.maxSchedulesPerDay) frees.push(day[day.length - config.maxSchedulesPerDay]!.atMs + DAY);
  if (spent + config.minPitchTinybar > config.dailyCapTinybar) {
    let left = spent; let at: number | null = null;
    // Open schedules free nothing until they settle, so only debits leaving the window count down.
    for (const debit of window) { left -= debit.tinybar; at = debit.atSec * 1000 + DAY; if (left + config.minPitchTinybar <= config.dailyCapTinybar) break; }
    frees.push(at ?? nowMs + DAY);
  }
  return { schedulesLastHour: hour.length, maxSchedulesPerHour: config.maxSchedulesPerHour, schedulesToday: day.length, maxSchedulesPerDay: config.maxSchedulesPerDay, treasurySpentTodayTinybar: spent.toString(), dailyCapTinybar: config.dailyCapTinybar.toString(), nextSlotAtMs: frees.length === 0 ? null : Math.max(...frees) };
}
