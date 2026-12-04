import { pegCheck } from "@three-keys/domain";
import type { MarketDeskPort, TreasuryHoldingsPort } from "./ports.js";

/** A reading older than this is shown as stale, never as current. */
export const MARKET_STALE_MS = 300_000;
type Reading<T> = T & { asOf: number; fetchedAtMs: number };
type PegView = { spot: number | null; twap: number | null; deviationBps: number | null; limitBps: number; ok: boolean };
type StressView = { ethUsd30mPct: number; btcEth30mPct: number };
export type MarketSnapshot = {
  treasury: { hbar: string; usdc: string; sauce: string; asOf: number } | null;
  peg: (Reading<PegView> & { stale: boolean }) | null;
  stress: (Reading<StressView> & { stale: boolean }) | null;
};

export function formatUnits(value: bigint, decimals: number, shown = 2): string {
  const scale = 10n ** BigInt(decimals); const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0").slice(0, shown);
  return shown === 0 ? whole.toString() : `${whole}.${fraction.padEnd(shown, "0")}`;
}

/** Treasury balances and the Ethereum peg/stress reading, refreshed by a slow background loop. Each part keeps its last good value, marked `stale` once it is older than five minutes. */
export class MarketWatcher {
  private value: { treasury: MarketSnapshot["treasury"]; peg: Reading<PegView> | null; stress: Reading<StressView> | null } = { treasury: null, peg: null, stress: null };
  constructor(private readonly deps: {
    holdings: TreasuryHoldingsPort; market: MarketDeskPort; treasuryAccountId: () => string | null; tokens: Array<{ symbol: "USDC" | "SAUCE"; tokenId: string }>;
    maxPegDeviationBps: number; nowMs: () => number;
  }) {}

  snapshot(): MarketSnapshot {
    const now = this.deps.nowMs(); const mark = <T extends { fetchedAtMs: number }>(value: T | null): (T & { stale: boolean }) | null => value === null ? null : { ...value, stale: now - value.fetchedAtMs > MARKET_STALE_MS };
    return { treasury: this.value.treasury, peg: mark(this.value.peg), stress: mark(this.value.stress) };
  }

  async tick(): Promise<void> {
    const now = this.deps.nowMs(); const treasury = this.deps.treasuryAccountId();
    if (treasury !== null) {
      try {
        const held = await this.deps.holdings.holdings(treasury, this.deps.tokens);
        const token = (symbol: string): string => { const entry = held.tokens.find((item) => item.symbol === symbol); return entry === undefined ? "0.00" : formatUnits(entry.balance, entry.decimals); };
        this.value = { ...this.value, treasury: { hbar: formatUnits(held.hbarTinybar, 8), usdc: token("USDC"), sauce: token("SAUCE"), asOf: now } };
      } catch { /* retain */ }
    }
    try {
      const reading = await this.deps.market.readPeg(); const peg = pegCheck(reading, this.deps.maxPegDeviationBps); const number = (value: number): number | null => Number.isFinite(value) ? value : null;
      this.value = { ...this.value, peg: { spot: number(peg.spot), twap: number(peg.twap), deviationBps: number(peg.deviationBps), limitBps: this.deps.maxPegDeviationBps, ok: peg.ok, asOf: now, fetchedAtMs: reading.fetchedAtMs } };
    } catch { /* retain */ }
    try {
      const stress = await this.deps.market.readStress();
      this.value = { ...this.value, stress: { ethUsd30mPct: stress.ethUsd30mPct, btcEth30mPct: stress.btcEth30mPct, asOf: now, fetchedAtMs: stress.fetchedAtMs } };
    } catch { /* retain */ }
  }
}
