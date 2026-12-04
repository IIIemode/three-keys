import { sha256 } from "@noble/hashes/sha2.js";

/** The browser address used for a faucet quota. Private/proxy addresses have no quota. */
export function ipLimitKey(address: string | null): string | null {
  if (address === null) return null;
  const ip = address.replace(/^::ffff:/, "");
  if (/^(127\.|::1$|172\.20\.)/.test(ip)) return null;
  if (!ip.includes(":")) return ip;
  const groups = ip.split(":");
  return `${groups.slice(0, 4).join(":")}::/64`;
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

export type PitchRoomState = "waiting" | "deliberating" | "settling" | "executed" | "swapFailed" | "rejected" | "expired" | "notProposed";

export function requestState(requestAtSec: number, proposed: boolean, nowMs: number, maxRequestAgeSec: number): PitchRoomState {
  if (proposed) return "deliberating";
  return Math.floor(nowMs / 1000) - requestAtSec > maxRequestAgeSec + 60 ? "notProposed" : "waiting";
}
