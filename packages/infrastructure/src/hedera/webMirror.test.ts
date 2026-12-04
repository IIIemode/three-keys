import { describe, expect, it } from "vitest";
import { MirrorClient } from "./mirrorClient.js";

function response(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }

describe("MirrorClient web reads", () => {
  it("counts only successful sponsor CryptoCreate records, following pagination", async () => {
    const seen: string[] = [];
    const create = (id: string, over: Record<string, unknown> = {}) => ({ name: "CRYPTOCREATEACCOUNT", result: "SUCCESS", transaction_id: id, ...over });
    const request = async (input: string | URL | Request) => {
      const url = String(input); seen.push(url);
      if (url.includes("page=2")) return response({ transactions: [create("0.0.5-300-1")], links: { next: null } });
      return response({ transactions: [create("0.0.5-100-1"), create("0.0.5-200-1", { result: "INSUFFICIENT_PAYER_BALANCE" }), create("0.0.9-250-1"), { name: "CRYPTOTRANSFER", result: "SUCCESS", transaction_id: "0.0.5-260-1" }], links: { next: "/api/v1/transactions?page=2" } });
    };
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).createdBySponsorSince("0.0.5", 90_500)).resolves.toBe(2);
    expect(seen[0]).toContain("account.id=0.0.5"); expect(seen[0]).toContain("timestamp=gte:90"); expect(seen[0]).toContain("transactiontype=CRYPTOCREATEACCOUNT");
  });
  it("reads treasury HBAR and token balances in one account read and the token decimals once", async () => {
    const seen: string[] = [];
    const request = async (input: string | URL | Request) => {
      const url = String(input); seen.push(url);
      if (url.includes("/tokens/0.0.1549")) return response({ decimals: "6" });
      if (url.includes("/tokens/0.0.1183558")) return response({ decimals: "6" });
      return response({ account: "0.0.50", balance: { balance: 123_456_789, tokens: [{ token_id: "0.0.1549", balance: 5_500_000 }] } });
    };
    const client = new MirrorClient("https://mirror.example", request as typeof fetch); const wanted = [{ symbol: "USDC", tokenId: "0.0.1549" }, { symbol: "SAUCE", tokenId: "0.0.1183558" }];
    await expect(client.holdings("0.0.50", wanted)).resolves.toEqual({ hbarTinybar: 123_456_789n, tokens: [{ symbol: "USDC", balance: 5_500_000n, decimals: 6 }, { symbol: "SAUCE", balance: 0n, decimals: 6 }] });
    await client.holdings("0.0.50", wanted); expect(seen.filter((url) => url.includes("/tokens/"))).toHaveLength(2);
  });
  it("refuses an account answer without a balance object", async () => {
    await expect(new MirrorClient("https://mirror.example", (async () => response({ account: "0.0.50" })) as typeof fetch).holdings("0.0.50", [])).rejects.toThrow("mirror account balance is invalid");
  });
});
