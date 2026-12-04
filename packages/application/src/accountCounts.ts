import { ServiceError } from "./errors.js";
import type { AccountCountsPort, AccountCreateCounterPort, AccountCounts, ClockPort } from "./ports.js";

const HOUR = 3_600_000; const DAY = 86_400_000;
/** The mirror node answers one query per 60-day range; the sponsor is younger than this, so 50 days is its whole history. */
const TOTAL_WINDOW = 50 * DAY;
/** A refresh that keeps failing may serve the last good value for this long; older than that the faucet refuses rather than guess. */
const MAX_AGE = 600_000;

/**
 * Sponsor-created accounts as the mirror node sees them. `read` serves the faucet check from a 10 s cache;
 * the faucet limit fails closed: before the first successful load, and when the last success is older than ten minutes, `read` answers 503.
 */
export class SponsorAccountCounts implements AccountCountsPort {
  private counts: AccountCounts = { hour: 0, day: 0, total: 0 };
  private at = -Infinity;
  private loaded = false;
  private inflight: Promise<void> | null = null;
  constructor(private readonly deps: { mirror: AccountCreateCounterPort; clock: ClockPort; sponsorAccountId: string; ttlMs?: number }) {}

  snapshot(): { counts: AccountCounts; asOf: number | null } { return { counts: this.counts, asOf: this.loaded ? this.at : null }; }

  async refresh(): Promise<void> {
    const now = this.deps.clock.nowMs(); const id = this.deps.sponsorAccountId;
    const [hour, day, total] = await Promise.all([this.deps.mirror.createdBySponsorSince(id, now - HOUR), this.deps.mirror.createdBySponsorSince(id, now - DAY), this.deps.mirror.createdBySponsorSince(id, now - TOTAL_WINDOW)]);
    this.counts = { hour, day, total }; this.at = now; this.loaded = true;
  }

  async read(nowMs: number): Promise<AccountCounts> {
    if (nowMs - this.at >= (this.deps.ttlMs ?? 10_000)) {
      this.inflight ??= this.refresh().catch(() => undefined).finally(() => { this.inflight = null; });
      await this.inflight;
    }
    if (!this.loaded) throw new ServiceError("account limits not loaded yet", 503);
    if (nowMs - this.at > MAX_AGE) throw new ServiceError("account limits are stale", 503);
    return this.counts;
  }
}
