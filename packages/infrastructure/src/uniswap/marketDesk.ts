import type { MarketDeskPort } from "@three-keys/application";
import type { PegReading } from "@three-keys/domain";
import { createPublicClient, fallback, http, parseAbi, type PublicClient } from "viem";
import { mainnet } from "viem/chains";

const usdc = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const;
const usdt = "0xdAC17F958D2ee523a2206206994597C13D831ec7" as const;
const quoter = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e" as const;
const pools = {
  peg: "0x3416cF6C708Da44DB2624D63ea0AAef7113527C6",
  eth: "0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640",
  btc: "0x4585FE77225b41b697C938B018E2Ac67Ac5a20c0",
} as const;
const poolAbi = parseAbi([
  "function observe(uint32[] secondsAgos) view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidityCumulativeX128s)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
]);
const quoterAbi = [{
  type: "function", name: "quoteExactInputSingle", stateMutability: "nonpayable",
  inputs: [{ name: "params", type: "tuple", components: [
    { name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "fee", type: "uint24" }, { name: "sqrtPriceLimitX96", type: "uint160" },
  ] }], outputs: [{ name: "amountOut", type: "uint256" }, { name: "sqrtPriceX96After", type: "uint160" }, { name: "initializedTicksCrossed", type: "uint32" }, { name: "gasEstimate", type: "uint256" }],
}] as const;

function meanTick(cumulatives: readonly bigint[]): number {
  const first = cumulatives[0];
  const last = cumulatives[1];
  if (first === undefined || last === undefined) throw new Error("Uniswap observe returned too few tick cumulatives");
  const delta = last - first;
  let mean = delta / 1_800n;
  if (delta < 0n && delta % 1_800n !== 0n) mean -= 1n;
  return Number(mean);
}

function changePct(twapTick: number, spotTick: number): number {
  return (1.0001 ** (spotTick - twapTick) - 1) * 100;
}

type Client = Pick<PublicClient, "multicall">;

/** Uniswap reads used by the USDC peg guard and the Gemini market-stress input. */
export class UniswapMarketDesk implements MarketDeskPort {
  private readonly client: Client;
  private readonly now: () => number;

  constructor(primaryRpc: string, backupRpc: string, client?: Client, now: () => number = Date.now) {
    this.client = client ?? createPublicClient({ chain: mainnet, transport: fallback([http(primaryRpc), http(backupRpc)]) });
    this.now = now;
  }

  private async readings(): Promise<{ peg: PegReading; stress: { ethUsd30mPct: number; btcEth30mPct: number; fetchedAtMs: number } }> {
    const result = await this.client.multicall({
      allowFailure: false,
      contracts: [
        { address: quoter, abi: quoterAbi, functionName: "quoteExactInputSingle", args: [{ tokenIn: usdc, tokenOut: usdt, amountIn: 1_000_000_000n, fee: 100, sqrtPriceLimitX96: 0n }] },
        { address: pools.peg, abi: poolAbi, functionName: "observe", args: [[1_800, 0]] },
        { address: pools.eth, abi: poolAbi, functionName: "observe", args: [[1_800, 0]] },
        { address: pools.eth, abi: poolAbi, functionName: "slot0" },
        { address: pools.btc, abi: poolAbi, functionName: "observe", args: [[1_800, 0]] },
        { address: pools.btc, abi: poolAbi, functionName: "slot0" },
      ],
    }) as unknown as [readonly [bigint, bigint, number, bigint], readonly [readonly bigint[], readonly bigint[]], readonly [readonly bigint[], readonly bigint[]], readonly [bigint, number], readonly [readonly bigint[], readonly bigint[]], readonly [bigint, number]];
    const fetchedAtMs = this.now();
    const pegTick = meanTick(result[1][0]);
    const ethTwap = meanTick(result[2][0]);
    const btcTwap = meanTick(result[4][0]);
    return {
      peg: { spotAmountIn: 1_000_000_000n, spotAmountOut: result[0][0], decimalsIn: 6, decimalsOut: 6, twapTick: pegTick, twapToken0IsUsdc: usdc.toLowerCase() < usdt.toLowerCase(), fetchedAtMs },
      stress: { ethUsd30mPct: -changePct(ethTwap, result[3][1]), btcEth30mPct: changePct(btcTwap, result[5][1]), fetchedAtMs },
    };
  }

  async readPeg(): Promise<PegReading> { return (await this.readings()).peg; }
  async readStress(): Promise<{ ethUsd30mPct: number; btcEth30mPct: number; fetchedAtMs: number }> { return (await this.readings()).stress; }
}
