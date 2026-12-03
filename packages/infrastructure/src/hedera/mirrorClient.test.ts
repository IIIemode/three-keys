import { describe, expect, it } from "vitest";
import { MirrorClient } from "./mirrorClient.js";

function response(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }

describe("MirrorClient", () => {
  it("queries the proposer and keeps only treasury-paid open schedules", async () => {
    const seen: string[] = [];
    const request = async (input: string | URL | Request) => {
      const path = String(input); seen.push(path);
      if (path.includes("page=2")) return response({ schedules: [{ schedule_id: "open-2", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "101.1", transaction_body: "x" }], links: { next: null } });
      return response({ schedules: [
        { schedule_id: "open-1", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "101.1", transaction_body: "x" },
        { schedule_id: "executed", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "101.1", executed_timestamp: "99.0", transaction_body: "x" },
        { schedule_id: "deleted", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "101.1", deleted: true, transaction_body: "x" },
        { schedule_id: "expired", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "100.0", transaction_body: "x" },
        { schedule_id: "other-payer", payer_account_id: "0.0.99", creator_account_id: "0.0.8", expiration_time: "101.1", transaction_body: "x" },
      ], links: { next: "/api/v1/schedules?page=2" } });
    };
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).listOpenTreasurySchedules("0.0.7", "0.0.8", 100n)).resolves.toEqual(["open-1", "open-2"]);
    expect(seen[0]).toContain("account.id=0.0.8");
    expect(seen).toHaveLength(2);
  });

  it("sums only successful rolling-window debits from the treasury", async () => {
    const request = async () => response({ transactions: [
      { result: "SUCCESS", consensus_timestamp: "100000.1", transfers: [{ account: "0.0.7", amount: -12 }, { account: "0.0.8", amount: 12 }] },
      { result: "SUCCESS", consensus_timestamp: "100000.2", transfers: [{ account: "0.0.7", amount: 9 }] },
      { result: "FAIL_INVALID", consensus_timestamp: "100000.3", transfers: [{ account: "0.0.7", amount: -100 }] },
      { result: "SUCCESS", consensus_timestamp: "13599.9", transfers: [{ account: "0.0.7", amount: -200 }] },
    ], links: { next: null } });
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).treasuryOutflowLast24hTinybar("0.0.7", 100000n)).resolves.toBe(12n);
  });

  it("returns null for an EVM address that the mirror has not created", async () => {
    const request = async () => response({ _status: { message: "not found" } }, 404);
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).accountIdByEvmAddress("0xabc")).resolves.toBeNull();
  });
});
