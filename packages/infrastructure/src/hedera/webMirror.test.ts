import { readFileSync } from "node:fs";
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
  const recorded = () => JSON.parse(readFileSync(new URL("./__fixtures__/accounts-by-publickey.json", import.meta.url), "utf8"));
  const KEY = "024ccb19f5f8a4620465e0b50e56494eb023a7cc1224bbec588750648e18a36a4f";
  it("lists live accounts that hold exactly this key, asking the mirror by public key with a small limit", async () => {
    const seen: string[] = []; const client = new MirrorClient("https://mirror.example", (async (input: string | URL | Request) => { seen.push(String(input)); return response(recorded()); }) as typeof fetch);
    await expect(client.accountsByPublicKey(KEY.toUpperCase())).resolves.toEqual(["0.0.11719236"]);
    expect(seen).toEqual([`https://mirror.example/api/v1/accounts?account.publickey=${KEY}&limit=5`]);
  });
  it("ignores deleted accounts and accounts whose key is not the asked one", async () => {
    const body = recorded(); const base = body.accounts[0];
    body.accounts = [{ ...base, account: "0.0.1", deleted: true }, { ...base, account: "0.0.2", key: { _type: "ECDSA_SECP256K1", key: `02${"11".repeat(32)}` } }, { ...base, account: "0.0.3", key: { _type: "ProtobufEncoded", key: KEY } }, base];
    await expect(new MirrorClient("https://mirror.example", (async () => response(body)) as typeof fetch).accountsByPublicKey(KEY)).resolves.toEqual(["0.0.11719236"]);
  });
  it("refuses to query by anything but a compressed secp256k1 key", async () => {
    await expect(new MirrorClient("https://mirror.example", (async () => response(recorded())) as typeof fetch).accountsByPublicKey("0x1234&limit=100")).rejects.toThrow("account key query is invalid");
  });
  it("names the account for a key only when the sponsor created it", async () => {
    const request = (creator: string) => (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("account.publickey")) return response(recorded());
      if (url.includes("/accounts/0.0.11719236")) return response({ created_timestamp: "1796332981.048692511" });
      return response({ transactions: [{ transaction_id: `${creator}-1796332973-100000000` }] });
    }) as typeof fetch;
    await expect(new MirrorClient("https://mirror.example", request("0.0.11724508")).sponsoredAccountFor(KEY, "0.0.11724508")).resolves.toBe("0.0.11719236");
    await expect(new MirrorClient("https://mirror.example", request("0.0.9")).sponsoredAccountFor(KEY, "0.0.11724508")).resolves.toBeNull();
  });
  const live = (name: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));
  const OPERATOR = "0.0.11597533";
  it("asks the mirror node for the sponsor's successful account creations with exactly the recorded query, and counts a recorded live answer", async () => {
    const seen: string[] = []; const client = new MirrorClient("https://mirror.example", (async (input: string | URL | Request) => { seen.push(String(input)); return response(live("sponsor-account-creates")); }) as typeof fetch);
    await expect(client.createdBySponsorSince(OPERATOR, 1_796_287_148_999)).resolves.toBe(3);
    expect(seen).toEqual([`https://mirror.example/api/v1/transactions?account.id=${OPERATOR}&timestamp=gte:1796287148&transactiontype=CRYPTOCREATEACCOUNT&result=success&limit=100&order=asc`]);
  });
  it("reads one account-create transaction by its own id in the mirror's dashed form, and returns the recorded result and new account", async () => {
    const seen: string[] = []; const client = new MirrorClient("https://mirror.example", (async (input: string | URL | Request) => { seen.push(String(input)); return response(live("transaction-account-create")); }) as typeof fetch);
    await expect(client.accountCreateResult("0.0.11597533@1796319778.183745542")).resolves.toEqual({ result: "SUCCESS", accountId: "0.0.11716692" });
    expect(seen).toEqual(["https://mirror.example/api/v1/transactions/0.0.11597533-1796319778-183745542"]);
  });
  it("pads the nanoseconds of a transaction id to nine digits for the mirror node", async () => {
    const seen: string[] = []; const client = new MirrorClient("https://mirror.example", (async (input: string | URL | Request) => { seen.push(String(input)); return response({ _status: { messages: [{ message: "Not found" }] } }, 404); }) as typeof fetch);
    await expect(client.accountCreateResult("0.0.77@1796319778.5")).resolves.toBeNull();
    expect(seen).toEqual(["https://mirror.example/api/v1/transactions/0.0.77-1796319778-000000005"]);
  });
  it("answers null while the mirror node has no record, and ignores a duplicate-submission record", async () => {
    const duplicate = live("transaction-account-create"); duplicate.transactions[0].result = "DUPLICATE_TRANSACTION";
    await expect(new MirrorClient("https://mirror.example", (async () => response(duplicate)) as typeof fetch).accountCreateResult("0.0.11597533@1796319778.183745542")).resolves.toBeNull();
  });
  it("reports an explicit failure of the create transaction without an account", async () => {
    const failed = live("transaction-account-create"); failed.transactions[0].result = "INSUFFICIENT_PAYER_BALANCE";
    await expect(new MirrorClient("https://mirror.example", (async () => response(failed)) as typeof fetch).accountCreateResult("0.0.11597533@1796319778.183745542")).resolves.toEqual({ result: "INSUFFICIENT_PAYER_BALANCE", accountId: null });
  });
  it("does not take an auto-created child account of another transaction for the outcome of an account create", async () => {
    await expect(new MirrorClient("https://mirror.example", (async () => response(live("transaction-auto-create-child"))) as typeof fetch).accountCreateResult("0.0.11597533@1796319814.230504890")).resolves.toBeNull();
  });
  it("refuses a malformed transaction id and surfaces a mirror error", async () => {
    await expect(new MirrorClient("https://mirror.example", (async () => response({})) as typeof fetch).accountCreateResult("../accounts")).rejects.toThrow("account-create transaction id is invalid");
    await expect(new MirrorClient("https://mirror.example", (async () => response({ _status: {} }, 500)) as typeof fetch).accountCreateResult("0.0.77@1.1")).rejects.toThrow("mirror 500");
  });
});
