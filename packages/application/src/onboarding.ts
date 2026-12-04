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
    // A key with an open attempt skips the early quota checks: that attempt already counts against them, and its retry must reach the
    // settlement by transaction id inside the queue instead of a 429 for the account it may already have paid for.
    const ip = ipLimitKey(input.ip, this.deps.exemptProxies);
    const retryOfOpenAttempt = (await this.deps.visitors.attemptFor(input.publicKey)) !== null;
    const ipCounts = await this.deps.ips.read();
    if (!retryOfOpenAttempt && this.ipLimited(ip, ipCounts, now)) throw new ServiceError("IP account limit", 429);
    // 7. Global quotas: the larger of mirror truth and our own attempt journal, plus requests still waiting in the queue (the one being
    // created is already in the journal; the authoritative recheck runs inside the queue).
    if (!retryOfOpenAttempt && await this.globalLimited(ipCounts, now, Math.max(0, this.pending - 1))) throw new ServiceError("account limit", 429);
    // 8. A bounded serialized queue: check and reservation of a place happen without an await in between.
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
      // 10. The quotas are checked again on the journal as it stands now: the checks above read it before waiting in the queue, so creations of
      // the same client that started meanwhile are only visible here. Creations are serialized, so nothing else writes the journal until this one saved it.
      const journal = await this.deps.ips.read();
      // The attempt's age counts from here, not from when the request waited in the queue.
      const startedAtMs = this.deps.clock.nowMs();
      if (this.ipLimited(ip, journal, startedAtMs)) throw new ServiceError("IP account limit", 429);
      if (await this.globalLimited(journal, startedAtMs, 0)) throw new ServiceError("account limit", 429);
      // The journal counts attempts, not successes, and is durable before the sponsor is called: a creation whose receipt is lost, or that is
      // found later by its transaction id, must still count against the limits.
      journal[GLOBAL_CREATIONS_KEY] = [...inWindow(journal[GLOBAL_CREATIONS_KEY] ?? [], DAY, startedAtMs), startedAtMs];
      if (ip !== null) journal[ip] = [...inWindow(journal[ip] ?? [], DAY, startedAtMs), startedAtMs];
      await this.deps.ips.save(journal);
      const transactionId = this.deps.sponsor.newTransactionId();
      await this.deps.visitors.beginAttempt({ publicKey: input.publicKey, transactionId, startedAtMs });
      const accountId = await this.deps.sponsor.createVisitor(input.publicKey, transactionId);
      await this.deps.visitors.save(input.publicKey, accountId);
      return { accountId };
    } finally { this.pending -= 1; release(); }
  }

  private ipLimited(ip: string | null, journal: Record<string, number[]>, now: number): boolean {
    return ip !== null && inWindow(journal[ip] ?? [], DAY, now).length >= this.deps.accountsPerIpPerDay;
  }

  private async globalLimited(journal: Record<string, number[]>, now: number, inFlight: number): Promise<boolean> {
    const allLocal = journal[GLOBAL_CREATIONS_KEY] ?? [];
    const mirror = await this.deps.counts.read(now);
    return Math.max(inWindow(allLocal, HOUR, now).length, mirror.hour) + inFlight >= this.deps.accountsPerHour || Math.max(inWindow(allLocal, DAY, now).length, mirror.day) + inFlight >= this.deps.accountsPerDay;
  }

  /**
   * An open attempt is asked about by its own transaction id. SUCCESS returns its account; an explicit failure, or a silent mirror once the
   * transaction can no longer execute and the mirror has caught up past that moment, drops the attempt so a new one may start; a silent mirror inside the window means "still settling".
   */
  private async settleEarlierAttempt(publicKey: string): Promise<string | null> {
    const attempt = await this.deps.visitors.attemptFor(publicKey);
    if (attempt === null) return null;
    let outcome: AccountCreateResult | null;
    try { outcome = await this.deps.lookup.accountCreateResult(attempt.transactionId); } catch { throw new ServiceError("account lookup unavailable", 503); }
    if (outcome === null) {
      if (this.deps.clock.nowMs() - attempt.startedAtMs < ATTEMPT_WINDOW_MS) throw new ServiceError("account creation still settling, retry in a minute", 503);
      // A silent mirror proves nothing while it lags: only a mirror that has already imported records past the window says the transaction never ran.
      let latestSec: bigint;
      try { latestSec = await this.deps.lookup.mirrorLatestSec(); } catch { throw new ServiceError("account lookup unavailable", 503); }
      if (latestSec <= BigInt(Math.floor(attempt.startedAtMs / 1000)) + BigInt(ATTEMPT_WINDOW_MS / 1000)) throw new ServiceError("account creation still settling, retry in a minute", 503);
    } else if (outcome.result === "SUCCESS") {
      if (outcome.accountId === null) throw new ServiceError("account lookup unavailable", 503);
      await this.deps.visitors.save(publicKey, outcome.accountId); return outcome.accountId;
    }
    await this.deps.visitors.clearAttempt(publicKey); return null;
  }
}
