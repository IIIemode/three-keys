import { inWindow, ipLimitKey, powIsValid, validCompressedSecp256k1 } from "@three-keys/domain";
import { ServiceError } from "./errors.js";
import type { AccountCountsPort, ChallengePort, ClockPort, IpLimitStorePort, SponsorLedgerPort, VisitorStorePort } from "./ports.js";

export type VisitorInput = { publicKey: string; challengeId: string; salt: string; expiresAt: number; mac: string; nonce: string; ip: string | null };

const HOUR = 3_600_000; const DAY = 86_400_000; const QUEUE = 5;

/** Serializes faucet creation and preserves the eight ordered checks from the public API. */
export class Onboarding {
  private pending = 0;
  private chain: Promise<void> = Promise.resolve();
  constructor(private readonly deps: {
    sponsor: SponsorLedgerPort; visitors: VisitorStorePort; ips: IpLimitStorePort; counts: AccountCountsPort; challenges: ChallengePort; clock: ClockPort;
    accountsPerHour: number; accountsPerDay: number; accountsPerIpPerDay: number; powBits: number; exemptProxies?: readonly string[];
  }) {}

  async create(input: VisitorInput): Promise<{ accountId: string }> {
    // 1. A malformed key must never reach storage or the sponsor.
    if (!validCompressedSecp256k1(input.publicKey)) throw new ServiceError("invalid public key", 400);
    // 2. Idempotency intentionally precedes challenge and quota checks: a retry never spends a limit.
    const existing = await this.deps.visitors.accountFor(input.publicKey);
    if (existing !== null) return { accountId: existing };
    const now = this.deps.clock.nowMs();
    // 3. The challenge is ours (HMAC) and still fresh.
    if (!this.deps.challenges.authentic(input)) throw new ServiceError("invalid challenge", 400);
    if (now > input.expiresAt) throw new ServiceError("expired challenge", 400);
    // 4. Proof of work binds the challenge salt to this very key.
    if (!powIsValid(input.salt, input.publicKey, input.nonce, this.deps.powBits)) throw new ServiceError("proof of work failed", 400);
    // 5. One use per challenge, claimed synchronously so two parallel requests cannot share it.
    if (this.deps.challenges.used(input.challengeId)) throw new ServiceError("challenge already used", 400);
    this.deps.challenges.markUsed(input.challengeId, input.expiresAt);
    // 6. Per-client quota. An unreadable store is 503 (thrown by the adapter), an absent one is empty.
    const ip = ipLimitKey(input.ip, this.deps.exemptProxies);
    const ipCounts = await this.deps.ips.read();
    if (ip !== null && inWindow(ipCounts[ip] ?? [], DAY, now).length >= this.deps.accountsPerIpPerDay) throw new ServiceError("IP account limit", 429);
    // 7. Global quotas: the larger of mirror truth and our own file, plus creations already in flight.
    const allLocal = Object.values(ipCounts).flat();
    const mirror = await this.deps.counts.read(now);
    const hour = Math.max(inWindow(allLocal, HOUR, now).length, mirror.hour) + this.pending;
    const day = Math.max(inWindow(allLocal, DAY, now).length, mirror.day) + this.pending;
    if (hour >= this.deps.accountsPerHour || day >= this.deps.accountsPerDay) throw new ServiceError("account limit", 429);
    // 8. A bounded serialized queue: check, count and debit happen without an await in between.
    if (this.pending >= QUEUE) throw new ServiceError("creation queue full", 429);
    this.pending += 1;
    const previous = this.chain; let release!: () => void;
    this.chain = new Promise<void>((resolve) => { release = resolve; });
    try {
      await previous;
      const accountId = await this.deps.sponsor.createVisitor(input.publicKey);
      await this.deps.visitors.save(input.publicKey, accountId);
      if (ip !== null) {
        const fresh = await this.deps.ips.read();
        fresh[ip] = [...inWindow(fresh[ip] ?? [], DAY, now), now];
        await this.deps.ips.save(fresh);
      }
      return { accountId };
    } finally { this.pending -= 1; release(); }
  }
}
