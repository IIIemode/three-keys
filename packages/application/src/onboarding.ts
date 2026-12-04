import { inWindow, ipLimitKey, powIsValid, validCompressedSecp256k1 } from "@three-keys/domain";
import type { AccountCreateCounterPort, ClockPort, IpLimitStorePort, SponsorLedgerPort, VisitorStorePort } from "./ports.js";

export type Challenge = { id: string; salt: string; expiresAt: number; mac: string; used: boolean };
export type VisitorInput = { publicKey: string; challengeId: string; salt: string; expiresAt: number; mac: string; nonce: string; ip: string | null };
export class OnboardingError extends Error { constructor(message: string, readonly status: number) { super(message); } }

/** Serializes faucet creation and preserves the eight ordered checks from the public API. */
export class Onboarding {
  private pending = 0;
  private chain = Promise.resolve();
  constructor(private readonly deps: {
    sponsor: SponsorLedgerPort; visitors: VisitorStorePort; ips: IpLimitStorePort; mirror: AccountCreateCounterPort; clock: ClockPort;
    sponsorAccountId: string; accountsPerHour: number; accountsPerDay: number; accountsPerIpPerDay: number; powBits: number;
    verifyChallenge: (input: Pick<VisitorInput, "challengeId" | "salt" | "expiresAt" | "mac">) => boolean; challenges: Map<string, Challenge>;
  }) {}
  async create(input: VisitorInput): Promise<{ accountId: string }> {
    // 1. A malformed key must never reach storage or the sponsor.
    if (!validCompressedSecp256k1(input.publicKey)) throw new OnboardingError("invalid public key", 400);
    // 2. Idempotency intentionally precedes challenge and quota checks.
    const existing = await this.deps.visitors.accountFor(input.publicKey);
    if (existing !== null) return { accountId: existing };
    const now = this.deps.clock.nowMs();
    // 3-5 are challenge authenticity, proof, then one-time use.
    const challenge = this.deps.challenges.get(input.challengeId);
    if (!this.deps.verifyChallenge(input) || challenge === undefined || challenge.salt !== input.salt || challenge.expiresAt !== input.expiresAt || now > input.expiresAt) throw new OnboardingError("expired challenge", 400);
    if (!powIsValid(input.salt, input.publicKey, input.nonce, this.deps.powBits)) throw new OnboardingError("proof of work failed", 400);
    if (challenge.used) throw new OnboardingError("challenge already used", 400);
    // 6. Corrupt store errors intentionally escape as 503 from its adapter.
    const ip = ipLimitKey(input.ip); const ipCounts = await this.deps.ips.read();
    if (ip !== null && inWindow(ipCounts[ip] ?? [], 86_400_000, now).length >= this.deps.accountsPerIpPerDay) throw new OnboardingError("IP account limit", 429);
    // 7. Mirror is authoritative when it is ahead; local data protects mirror lag.
    const allLocal = Object.values(ipCounts).flat();
    const localHour = inWindow(allLocal, 3_600_000, now).length; const localDay = inWindow(allLocal, 86_400_000, now).length;
    const [mirrorHour, mirrorDay] = await Promise.all([this.deps.mirror.createdBySponsorSince(this.deps.sponsorAccountId, now - 3_600_000), this.deps.mirror.createdBySponsorSince(this.deps.sponsorAccountId, now - 86_400_000)]);
    if (Math.max(localHour, mirrorHour) + this.pending >= this.deps.accountsPerHour || Math.max(localDay, mirrorDay) + this.pending >= this.deps.accountsPerDay) throw new OnboardingError("account limit", 429);
    // 8. A bounded serialized queue makes the final check and debit atomic in-process.
    if (this.pending >= 5) throw new OnboardingError("creation queue full", 429);
    this.pending += 1; challenge.used = true;
    const previous = this.chain; let release!: () => void; this.chain = new Promise<void>((resolve) => { release = resolve; });
    try { await previous; const accountId = await this.deps.sponsor.createVisitor(input.publicKey); await this.deps.visitors.save(input.publicKey, accountId); if (ip !== null) { ipCounts[ip] = [...inWindow(ipCounts[ip] ?? [], 86_400_000, now), now]; await this.deps.ips.save(ipCounts); } return { accountId }; }
    finally { this.pending -= 1; release(); }
  }
}
