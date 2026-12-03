import { encodeAbiParameters } from "viem";
import { describe, expect, it } from "vitest";
import { SaucerSwapDex } from "./dex.js";

describe("SaucerSwapDex", () => {
  it("posts the exact WHBAR-token getAmountsOut calldata and decodes its result", async () => {
    let init: RequestInit | undefined;
    const request = async (_input: string | URL | Request, options?: RequestInit) => {
      init = options;
      return new Response(JSON.stringify({ result: encodeAbiParameters([{ type: "uint256[]" }], [[100000000n, 4936032n]]) }), { status: 200 });
    };
    const dex = new SaucerSwapDex("https://mirror.example", {
      routerEvmAddress: "0x0000000000000000000000000000000000004b40",
      whbarTokenEvmAddress: "0x0000000000000000000000000000000000003ad2",
      tokenEvmAddress: { USDC: "0x0000000000000000000000000000000000001549", SAUCE: "0x0000000000000000000000000000000000000001" },
    }, request as typeof fetch, () => 123);
    await expect(dex.quoteHbarToToken(100000000n, "USDC")).resolves.toEqual({ amountInTinybar: 100000000n, to: "USDC", amountOut: 4936032n, fetchedAtMs: 123 });
    expect(JSON.parse(String(init?.body))).toEqual({
      data: "0xd06ca61f0000000000000000000000000000000000000000000000000000000005f5e100000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000003ad20000000000000000000000000000000000000000000000000000000000001549",
      to: "0x0000000000000000000000000000000000004b40", block: "latest",
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("times out a quote request", async () => {
    const request = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => await new Promise((_, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) reject(signal.reason);
      else signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const dex = new SaucerSwapDex("https://mirror.example", {
      routerEvmAddress: "0x0000000000000000000000000000000000004b40",
      whbarTokenEvmAddress: "0x0000000000000000000000000000000000003ad2",
      tokenEvmAddress: { USDC: "0x0000000000000000000000000000000000001549", SAUCE: "0x000000000000000000000000000000000000120f46" },
    }, request as typeof fetch, Date.now, { timeoutMs: 1 });
    await expect(dex.quoteHbarToToken(100000000n, "USDC")).rejects.toThrow();
  });
});
