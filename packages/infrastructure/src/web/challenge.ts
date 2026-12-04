import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ChallengeInput, ChallengePort } from "@three-keys/application";

export type IssuedChallenge = { id: string; salt: string; bits: number; expiresAt: number; mac: string; serverTimeMs: number };

/** Stateless proof-of-work challenges authenticated by a process-lifetime secret; only used ids are remembered, until they expire. */
export class HmacChallenges implements ChallengePort {
  private readonly used_ = new Map<string, number>();
  constructor(private readonly nowMs: () => number, private readonly secret: Uint8Array = randomBytes(32), private readonly ttlMs = 300_000) {}

  private mac(id: string, salt: string, expiresAt: number): Buffer { return createHmac("sha256", this.secret).update(`${id}:${salt}:${expiresAt}`).digest(); }

  issue(bits: number): IssuedChallenge {
    const now = this.nowMs(); const id = randomBytes(18).toString("hex"); const salt = randomBytes(20).toString("hex"); const expiresAt = now + this.ttlMs;
    return { id, salt, bits, expiresAt, mac: this.mac(id, salt, expiresAt).toString("hex"), serverTimeMs: now };
  }

  authentic(input: ChallengeInput): boolean {
    if (typeof input.challengeId !== "string" || typeof input.salt !== "string" || !Number.isSafeInteger(input.expiresAt) || typeof input.mac !== "string" || !/^[0-9a-f]{64}$/.test(input.mac)) return false;
    return timingSafeEqual(this.mac(input.challengeId, input.salt, input.expiresAt), Buffer.from(input.mac, "hex"));
  }

  used(challengeId: string): boolean { return this.used_.has(challengeId); }

  markUsed(challengeId: string, expiresAt: number): void {
    const now = this.nowMs();
    for (const [id, until] of this.used_) if (until < now) this.used_.delete(id);
    this.used_.set(challengeId, expiresAt);
  }
}
