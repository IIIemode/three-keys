import { pegCheck } from "@three-keys/domain";
import type { MarketDeskPort, TreasuryHoldingsPort } from "./ports.js";

export type MarketSnapshot = {
  treasury: { hbar: string; usdc: string; sauce: string; asOf: number } | null;
  peg: { spot: number | null; twap: number | null; deviationBps: number | null; limitBps: number; ok: boolean; asOf: number } | null;
  stress: { ethUsd30mPct: number; btcEth30mPct: number; asOf: number } | null;
};

export function formatUnits(value: bigint, decimals: number, shown = 2): string {
  const scale = 10n ** BigInt(decimals); const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0").slice(0, shown);
  return shown === 0 ? whole.toString() : `${whole}.${fraction.padEnd(shown, "0")}`;
}

/** Treasury balances and the Ethereum peg/stress reading, refreshed by a slow background loop. Each part keeps its last good value. */
export class MarketWatcher {
  private value: MarketSnapshot = { treasury: null, peg: null, stress: null };
  constructor(private readonly deps: {
    holdings: TreasuryHoldingsPort; market: MarketDeskPort; treasuryAccountId: () => string | null; tokens: Array<{ symbol: "USDC" | "SAUCE"; tokenId: string }>;
    maxPegDeviationBps: number; nowMs: () => number;
  }) {}

  snapshot(): MarketSnapshot { return this.value; }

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
      this.value = { ...this.value, peg: { spot: number(peg.spot), twap: number(peg.twap), deviationBps: number(peg.deviationBps), limitBps: this.deps.maxPegDeviationBps, ok: peg.ok, asOf: now } };
    } catch { /* retain */ }
    try {
      const stress = await this.deps.market.readStress();
      this.value = { ...this.value, stress: { ethUsd30mPct: stress.ethUsd30mPct, btcEth30mPct: stress.btcEth30mPct, asOf: now } };
    } catch { /* retain */ }
  }
}
