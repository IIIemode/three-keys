import type { PolicyConfig } from "@three-keys/domain";

/** Pinned monetary policy shared by the live startup gate and generated deployment files. */
export const policy = (treasuryId: string): PolicyConfig => ({
  treasuryAccountId: treasuryId,
  treasuryEvmAddress: `0x${BigInt(treasuryId.split(".")[2]!).toString(16).padStart(40, "0")}`,
  routerEvmAddress: "0x0000000000000000000000000000000000004b40",
  whbarEvmAddress: "0x0000000000000000000000000000000000003ad2",
  tokenEvmAddress: { USDC: "0x0000000000000000000000000000000000001549", SAUCE: "0x0000000000000000000000000000000000120f46" },
  swapSelector: "0x7ff36ab5", perPitchCapTinybar: 200_000_000n, dailyCapTinybar: 2_000_000_000n,
  maxSlippageBps: 200, maxQuoteAgeMs: 60_000, maxDeadlineWindowSec: 900, maxGas: 300_000n,
  maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50, maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600,
});
