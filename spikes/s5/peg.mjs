// Pure peg check. No I/O. Inputs are raw on-chain integers.
// pool tick price = token1/token0 in raw units: 1.0001^tick. Adjust by decimals.
export function tickToPrice(tick, dec0, dec1) {
  return Math.pow(1.0001, tick) * Math.pow(10, dec0 - dec1); // token1 per token0, human units
}
// Returns price of USDC in USDT (USDT per 1 USDC).
// usdcIsToken0: true if USDC sorts before USDT (it does on mainnet).
export function pegCheck({ spotOut, spotIn, spotDecIn = 6, spotDecOut = 6, twapTick, usdcIsToken0 = true, dec0 = 6, dec1 = 6, threshold = 0.005 }) {
  const spot = (Number(spotOut) / 10 ** spotDecOut) / (Number(spotIn) / 10 ** spotDecIn);
  let twap = tickToPrice(twapTick, dec0, dec1); // token1 per token0
  if (!usdcIsToken0) twap = 1 / twap;
  const deviation = Math.max(Math.abs(spot - 1), Math.abs(twap - 1));
  return { spot, twap, deviation, ok: Number.isFinite(deviation) && deviation <= threshold };
}
