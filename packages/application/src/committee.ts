import type { TreasuryKey } from "./ports.js";

const compressedSecp256k1 = /^(02|03)[0-9a-f]{64}$/i;

function normalizedUnique(keys: string[]): Set<string> | null {
  if (keys.some((key) => !compressedSecp256k1.test(key))) return null;
  const normalized = keys.map((key) => key.toLowerCase());
  const set = new Set(normalized);
  return set.size === normalized.length ? set : null;
}

/** Verifies that the ENS committee is exactly the native 2-of-3 treasury key. */
export function checkCommitteeMatchesTreasury(memberPubkeys: string[], treasuryKey: TreasuryKey | null): { ok: boolean; reason?: string } {
  if (treasuryKey === null) return { ok: false, reason: "treasury key is missing" };
  if (treasuryKey.kind !== "threshold") return { ok: false, reason: "treasury key is not threshold" };
  if (treasuryKey.threshold !== 2) return { ok: false, reason: "treasury threshold is not 2" };
  if (treasuryKey.keys.length !== 3 || memberPubkeys.length !== 3) return { ok: false, reason: "committee must contain exactly three keys" };
  const members = normalizedUnique(memberPubkeys);
  const treasury = normalizedUnique(treasuryKey.keys);
  if (members === null || treasury === null) return { ok: false, reason: "keys must be unique compressed secp256k1 hex" };
  if (members.size !== treasury.size || [...members].some((key) => !treasury.has(key))) return { ok: false, reason: "committee keys differ from treasury keys" };
  return { ok: true };
}
