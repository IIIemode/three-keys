import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { parsePitch, type SwapTarget } from "./action.js";

/** Browser and CLI share this closed request builder. */
export function buildPitch(target: SwapTarget, hbar: string, thesis: string, id: string): { pitchId: string; action: { kind: "swap"; to: SwapTarget; amountTinybar: string }; thesis: string } {
  if (!/^[0-9]+(?:\.[0-9]{1,8})?$/.test(hbar) || Number(hbar) <= 0) throw new Error("hbar must be a positive decimal with at most 8 decimals");
  if (!/^pitch-[a-z0-9]{8,59}$/.test(id)) throw new Error("pitch id is invalid");
  const [whole, fraction = ""] = hbar.split(".");
  const pitch = { pitchId: id, action: { kind: "swap" as const, to: target, amountTinybar: (BigInt(whole!) * 100_000_000n + BigInt((fraction + "00000000").slice(0, 8))).toString() }, thesis };
  const checked = parsePitch(pitch); if ("error" in checked) throw new Error(checked.error);
  return pitch;
}

export function validCompressedSecp256k1(publicKey: string): boolean {
  if (!/^(02|03)[0-9a-f]{64}$/i.test(publicKey)) return false;
  try { secp256k1.Point.fromHex(publicKey); return true; } catch { return false; }
}

export function powIsValid(salt: string, publicKey: string, nonce: string, bits: number): boolean {
  if (!Number.isSafeInteger(bits) || bits < 0 || bits > 256 || typeof nonce !== "string" || nonce.length > 128) return false;
  const hash = sha256(new TextEncoder().encode(`${salt}:${publicKey}:${nonce}`));
  let remaining = bits;
  for (const byte of hash) { if (remaining <= 0) return true; const zeros = byte === 0 ? 8 : Math.clz32(byte) - 24; if (zeros < remaining) return false; remaining -= zeros; }
  return remaining <= 0;
}

export function sha256HexBytes(input: string): string { return bytesToHex(sha256(new TextEncoder().encode(input))); }
