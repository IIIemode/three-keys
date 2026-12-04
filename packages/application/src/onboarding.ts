import { inWindow, ipLimitKey, powIsValid, validCompressedSecp256k1 } from "@three-keys/domain";
import { ServiceError } from "./errors.js";
import type { AccountCountsPort, AccountCreateResult, ChallengePort, ClockPort, IpLimitStorePort, SponsorLedgerPort, SponsoredAccountLookupPort, VisitorStorePort } from "./ports.js";

export type VisitorInput = { publicKey: string; challengeId: string; salt: string; expiresAt: number; mac: string; nonce: string; ip: string | null };

const HOUR = 3_600_000; const DAY = 86_400_000; const QUEUE = 5;
/** A transaction is valid for 120 s from its start; after this long without a mirror record it can no longer execute (60 s of reserve for clock drift). */
export const ATTEMPT_WINDOW_MS = 180_000;
/** Reserved key in the creation-time file: every creation, whether or not the client has a per-IP key. No client address can look like it. */
export const GLOBAL_CREATIONS_KEY = "*";

/** Serializes faucet creation and preserves the eight ordered checks from the public API. */
export class Onboarding {
  private pending = 0;
  private chain: Promise<void> = Promise.resolve();
  constructor(private readonly deps: {
    sponsor: SponsorLedgerPort; lookup: SponsoredAccountLookupPort; visitors: VisitorStorePort; ips: IpLimitStorePort; counts: AccountCountsPort; challenges: ChallengePort; clock: ClockPort;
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
    // 7. Global quotas: the larger of mirror truth and our own creation journal, plus creations already in flight.
    const allLocal = ipCounts[GLOBAL_CREATIONS_KEY] ?? [];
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
      // 9. Idempotency across an unknown outcome: an earlier attempt may have created the account before its receipt or record was lost.
      const known = await this.deps.visitors.accountFor(input.publicKey);
      if (known !== null) return { accountId: known };
      const settled = await this.settleEarlierAttempt(input.publicKey);
      if (settled !== null) return { accountId: settled };
      let created: string | null;
      try { created = await this.deps.lookup.sponsoredAccountFor(input.publicKey); } catch { throw new ServiceError("account lookup unavailable", 503); }
      if (created !== null) { await this.deps.visitors.save(input.publicKey, created); return { accountId: created }; }
      // The attempt is durable before the sponsor is called, and its age counts from here, not from when the request waited in the queue.
      const startedAtMs = this.deps.clock.nowMs();
      const transactionId = this.deps.sponsor.newTransactionId();
      await this.deps.visitors.beginAttempt({ publicKey: input.publicKey, transactionId, startedAtMs });
      const accountId = await this.deps.sponsor.createVisitor(input.publicKey, transactionId);
      // The journal comes first: it is what protects the sponsor, and it must not depend on a client address or on the key record.
      const fresh = await this.deps.ips.read();
      fresh[GLOBAL_CREATIONS_KEY] = [...inWindow(fresh[GLOBAL_CREATIONS_KEY] ?? [], DAY, now), now];
      if (ip !== null) fresh[ip] = [...inWindow(fresh[ip] ?? [], DAY, now), now];
      await this.deps.ips.save(fresh);
      await this.deps.visitors.save(input.publicKey, accountId);
      return { accountId };
    } finally { this.pending -= 1; release(); }
  }

  /**
   * An open attempt is asked about by its own transaction id. SUCCESS returns its account; an explicit failure, or a silent mirror once the
   * transaction can no longer execute, drops the attempt so a new one may start; a silent mirror inside the window means "still settling".
   */
  private async settleEarlierAttempt(publicKey: string): Promise<string | null> {
    const attempt = await this.deps.visitors.attemptFor(publicKey);
    if (attempt === null) return null;
    let outcome: AccountCreateResult | null;
    try { outcome = await this.deps.lookup.accountCreateResult(attempt.transactionId); } catch { throw new ServiceError("account lookup unavailable", 503); }
    if (outcome === null) {
      if (this.deps.clock.nowMs() - attempt.startedAtMs < ATTEMPT_WINDOW_MS) throw new ServiceError("account creation still settling, retry in a minute", 503);
    } else if (outcome.result === "SUCCESS") {
      if (outcome.accountId === null) throw new ServiceError("account lookup unavailable", 503);
      await this.deps.visitors.save(publicKey, outcome.accountId); return outcome.accountId;
    }
    await this.deps.visitors.clearAttempt(publicKey); return null;
  }
}
