import { createPublicClient, custom, encodeAbiParameters } from "viem";
import { mainnet } from "viem/chains";
import { describe, expect, it } from "vitest";
import { UniswapMarketDesk } from "./marketDesk.js";

const recorded = [
  [1000935208n, 0n, 0, 0n],
  [[0n, 16200n], [0n, 0n]],
  [[0n, 364500000n], [0n, 0n]],
  [0n, 202511],
  [[0n, 477619200n], [0n, 0n]],
  [0n, 265289],
] as const;

const multicallResult = encodeAbiParameters(
  [{ type: "tuple[]", components: [{ name: "success", type: "bool" }, { name: "returnData", type: "bytes" }] }],
  [[
    { success: true, returnData: encodeAbiParameters([{ type: "uint256" }, { type: "uint160" }, { type: "uint32" }, { type: "uint256" }], recorded[0]) },
    { success: true, returnData: encodeAbiParameters([{ type: "int56[]" }, { type: "uint160[]" }], recorded[1]) },
    { success: true, returnData: encodeAbiParameters([{ type: "int56[]" }, { type: "uint160[]" }], recorded[2]) },
    { success: true, returnData: encodeAbiParameters([{ type: "uint160" }, { type: "int24" }, { type: "uint16" }, { type: "uint16" }, { type: "uint16" }, { type: "uint8" }, { type: "bool" }], [0n, 202511, 0, 0, 0, 0, true]) },
    { success: true, returnData: encodeAbiParameters([{ type: "int56[]" }, { type: "uint160[]" }], recorded[4]) },
    { success: true, returnData: encodeAbiParameters([{ type: "uint160" }, { type: "int24" }, { type: "uint16" }, { type: "uint16" }, { type: "uint16" }, { type: "uint8" }, { type: "bool" }], [0n, 265289, 0, 0, 0, 0, true]) },
  ]],
);

describe("UniswapMarketDesk", () => {
  it("maps one recorded multicall to the exact peg and thirty-minute stress readings", async () => {
    let calls = 0;
    const client = createPublicClient({ chain: mainnet, transport: custom({ request: async ({ method }) => {
      if (method !== "eth_call") throw new Error(`unexpected RPC method ${method}`);
      calls += 1;
      return multicallResult;
    } }) });
    const desk = new UniswapMarketDesk("https://primary", "https://backup", client, () => 99);
    await expect(desk.readPeg()).resolves.toEqual({ spotAmountIn: 1000000000n, spotAmountOut: 1000935208n, decimalsIn: 6, decimalsOut: 6, twapTick: 9, twapToken0IsUsdc: true, fetchedAtMs: 99 });
    await expect(desk.readStress()).resolves.toEqual({ ethUsd30mPct: expect.closeTo(-0.110055, 5), btcEth30mPct: expect.closeTo(-0.548463, 5), fetchedAtMs: 99 });
    expect(calls).toBe(2);
  });

  it("throws when a multicall item fails", async () => {
    const client = { multicall: async () => { throw new Error("multicall item failed"); } };
    await expect(new UniswapMarketDesk("https://primary", "https://backup", client as never).readPeg()).rejects.toThrow("multicall item failed");
  });
});
