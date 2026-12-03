import type { DexPort } from "@three-keys/application";
import type { SwapTarget } from "@three-keys/domain";
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";

const routerAbi = parseAbi(["function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)"]);

export type SaucerSwapConfig = {
  routerEvmAddress: `0x${string}`;
  whbarTokenEvmAddress: `0x${string}`;
  tokenEvmAddress: Record<SwapTarget, `0x${string}`>;
};

export type SaucerSwapOptions = { timeoutMs?: number };

/** SaucerSwap V1 quote reader. The path deliberately starts with the WHBAR token, not its contract. */
export class SaucerSwapDex implements DexPort {
  private readonly base: string;
  private readonly config: SaucerSwapConfig;
  private readonly request: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(mirrorBaseUrl: string, config: SaucerSwapConfig, request: typeof fetch = fetch, now: () => number = Date.now, options: SaucerSwapOptions = {}) {
    this.base = mirrorBaseUrl.replace(/\/$/, "");
    this.config = config;
    this.request = request;
    this.now = now;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1) throw new Error("SaucerSwap timeout must be a positive integer");
  }

  async quoteHbarToToken(amountTinybar: bigint, target: SwapTarget): Promise<{ amountInTinybar: bigint; to: SwapTarget; amountOut: bigint; fetchedAtMs: number }> {
    const path = [this.config.whbarTokenEvmAddress, this.config.tokenEvmAddress[target]];
    const data = encodeFunctionData({ abi: routerAbi, functionName: "getAmountsOut", args: [amountTinybar, path] });
    const response = await this.request(`${this.base}/api/v1/contracts/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data, to: this.config.routerEvmAddress, block: "latest" }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const body = await response.json() as { result?: `0x${string}` };
    if (!response.ok || body.result === undefined) throw new Error(`SaucerSwap quote failed: ${response.status}`);
    const amounts = decodeFunctionResult({ abi: routerAbi, functionName: "getAmountsOut", data: body.result });
    const amountOut = amounts.at(-1);
    if (amountOut === undefined) throw new Error("SaucerSwap quote returned no output");
    return { amountInTinybar: amountTinybar, to: target, amountOut, fetchedAtMs: this.now() };
  }
}
