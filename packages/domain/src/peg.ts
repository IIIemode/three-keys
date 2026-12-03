export type PegReading = {
  spotAmountIn: bigint;
  spotAmountOut: bigint;
  decimalsIn: number;
  decimalsOut: number;
  twapTick: number;
  twapToken0IsUsdc: boolean;
  fetchedAtMs: number;
};

export type PegResult = { spot: number; twap: number; deviationBps: number; ok: boolean };

function failed(): PegResult {
  return { spot: Number.NaN, twap: Number.NaN, deviationBps: Number.NaN, ok: false };
}

export function pegCheck(reading: PegReading, maxDeviationBps: number): PegResult {
  if (
    reading.spotAmountIn <= 0n ||
    reading.spotAmountOut <= 0n ||
    !Number.isInteger(reading.decimalsIn) ||
    !Number.isInteger(reading.decimalsOut) ||
    reading.decimalsIn < 0 ||
    reading.decimalsOut < 0 ||
    !Number.isInteger(reading.twapTick)
  ) return failed();

  const spot = (Number(reading.spotAmountOut) / 10 ** reading.decimalsOut) /
    (Number(reading.spotAmountIn) / 10 ** reading.decimalsIn);
  const tickPrice = 1.0001 ** reading.twapTick;
  const twap = reading.twapToken0IsUsdc ? tickPrice : 1 / tickPrice;
  const deviationBps = Math.max(Math.abs(spot - 1), Math.abs(twap - 1)) * 10_000;
  if (!Number.isFinite(spot) || !Number.isFinite(twap) || !Number.isFinite(deviationBps)) return failed();
  return { spot, twap, deviationBps, ok: deviationBps <= maxDeviationBps };
}
