import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkCommitteeMatchesTreasury } from "@three-keys/application";
import { MirrorClient } from "./mirrorClient.js";
import { HederaProposerLedger } from "./proposerLedger.js";

function response(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }

const requireFromSdk = createRequire(createRequire(import.meta.url).resolve("@hiero-ledger/sdk"));
const { proto } = requireFromSdk("@hiero-ledger/proto") as { proto: any };
const treasuryAccount = JSON.parse(readFileSync(new URL("./__fixtures__/account-0.0.11716692.json", import.meta.url), "utf8"));

function protobufAccount(mutator: (key: any) => void): Record<string, any> {
  const key = proto.Key.decode(Buffer.from(treasuryAccount.key.key, "hex"));
  mutator(key);
  return { ...treasuryAccount, key: { _type: "ProtobufEncoded", key: Buffer.from(proto.Key.encode(key).finish()).toString("hex") } };
}

describe("MirrorClient", () => {
  it("reads ordered topic messages after a cursor and reads one request message", async () => {
    const message = (sequence: number) => ({ sequence_number: sequence, consensus_timestamp: `${sequence}.1`, payer_account_id: "0.0.7", message: "e30=" });
    const seen: string[] = [];
    const request = async (input: string | URL | Request) => {
      const value = String(input); seen.push(value);
      if (value.includes("/messages/9")) return response(message(9));
      if (value.includes("page=2")) return response({ messages: [message(8)], links: { next: null } });
      return response({ messages: [message(7)], links: { next: "/api/v1/topics/0.0.1/messages?page=2" } });
    };
    const client = new MirrorClient("https://mirror.example", request as typeof fetch);
    await expect(client.topicMessagesAfter("0.0.1", 6)).resolves.toMatchObject([{ sequenceNumber: 7, chunkTotal: 1 }, { sequenceNumber: 8, chunkTotal: 1 }]);
    await expect(client.topicMessage("0.0.1", 9)).resolves.toMatchObject({ sequenceNumber: 9, payerAccountId: "0.0.7" });
    expect(seen[0]).toContain("sequencenumber=gte:7");
  });
  it("reads a topic from its first message with gte:1 (the live mirror answers 400 to sequencenumber=gt:0)", async () => {
    const seen: string[] = []; const request = async (input: string | URL | Request) => { seen.push(String(input)); return response({ messages: [], links: { next: null } }); };
    await new MirrorClient("https://mirror.example", request as typeof fetch).topicMessagesAfter("0.0.1", 0);
    expect(seen[0]).toContain("sequencenumber=gte:1"); expect(seen[0]).not.toContain("gt:0");
  });
  it("reads a topic head in one descending-message request", async () => {
    let seen = ""; const request = async (input: string | URL | Request) => { seen = String(input); return response({ messages: [{ sequence_number: 41, consensus_timestamp: "1.0", payer_account_id: "0.0.7", message: "e30=" }] }); };
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).topicHeadSequence("0.0.1")).resolves.toBe(41);
    expect(seen).toContain("order=desc&limit=1");
  });
  it("reads one bounded ascending topic page and recent messages without pagination", async () => {
    const seen: string[] = []; const message = (sequence: number) => ({ sequence_number: sequence, consensus_timestamp: `${sequence}.0`, payer_account_id: "0.0.7", message: "e30=" });
    const request = async (input: string | URL | Request) => { seen.push(String(input)); return response({ messages: String(input).includes("order=desc") ? [message(9), message(8)] : [message(7), message(8)] }); };
    const client = new MirrorClient("https://mirror.example", request as typeof fetch);
    await expect(client.topicMessagesPage("0.0.1", 6, 2)).resolves.toMatchObject([{ sequenceNumber: 7 }, { sequenceNumber: 8 }]);
    await expect(client.latestTopicMessages("0.0.1", 2)).resolves.toMatchObject([{ sequenceNumber: 9 }, { sequenceNumber: 8 }]);
    expect(seen[0]).toContain("sequencenumber=gte:7&limit=2&order=asc"); expect(seen[1]).toContain("order=desc&limit=2");
  });
  it.each([0, 101, 1.5])("rejects an invalid bounded topic limit", async (limit) => {
    const client = new MirrorClient("https://mirror.example", (async () => response({ messages: [] })) as typeof fetch);
    await expect(client.topicMessagesPage("0.0.1", 0, limit)).rejects.toThrow("page limit");
    await expect(client.latestTopicMessages("0.0.1", limit)).rejects.toThrow("page limit");
  });

  it("returns null only for a missing topic message and throws for other errors", async () => {
    const client = new MirrorClient("https://mirror.example", (async (input: string | URL | Request) => response({}, String(input).endsWith("/1") ? 404 : 503)) as typeof fetch);
    await expect(client.topicMessage("0.0.1", 1)).resolves.toBeNull();
    await expect(client.topicMessage("0.0.1", 2)).rejects.toThrow("mirror 503");
  });
  it("turns a non-JSON body (a proxy error page) into a MirrorError with the status, not a bare SyntaxError", async () => {
    const page = (status: number) => (async () => new Response("<html><body>502 Bad Gateway</body></html>", { status, headers: { "content-type": "text/html" } })) as typeof fetch;
    const proxy = new MirrorClient("https://mirror.example", page(502));
    const notJson = { name: "MirrorError", message: "mirror 502: body is not JSON" };
    await expect(proxy.topicMessagesPage("0.0.1", 0, 100)).rejects.toMatchObject(notJson);
    await expect(proxy.topicHeadSequence("0.0.1")).rejects.toMatchObject(notJson);
    await expect(proxy.topicMessage("0.0.1", 2)).rejects.toMatchObject(notJson);
    await expect(proxy.getSchedule("0.0.5")).rejects.toMatchObject(notJson);
    await expect(proxy.scheduledInnerResultAt("1.000000001")).rejects.toMatchObject(notJson);
    await expect(proxy.treasuryDebitsLast24h("0.0.7", 100n)).rejects.toMatchObject(notJson);
    await expect(new MirrorClient("https://mirror.example", page(200)).getSchedule("0.0.5")).rejects.toMatchObject({ name: "MirrorError", message: "mirror 200: body is not JSON" });
  });
  it("treats a null request-topic chunk_info as one chunk", async () => {
    const client = new MirrorClient("https://mirror.example", (async () => response({ sequence_number: 1, consensus_timestamp: "1.0", payer_account_id: "0.0.7", message: "e30=", chunk_info: null })) as typeof fetch);
    await expect(client.topicMessage("0.0.1", 1)).resolves.toMatchObject({ chunkTotal: 1 });
  });

  it("rejects malformed topic lists and times out topic reads", async () => {
    const malformed = new MirrorClient("https://mirror.example", (async () => response({ messages: {} })) as typeof fetch);
    await expect(malformed.topicMessagesAfter("0.0.1", 0)).rejects.toThrow("mirror messages is not an array");
    const hanging = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => await new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }));
    await expect(new MirrorClient("https://mirror.example", hanging as typeof fetch, { timeoutMs: 1 }).topicMessagesAfter("0.0.1", 0)).rejects.toThrow();
  });
  it("turns the mirror's base64 signer key prefixes into hex, the form ENS committee keys use", async () => {
    // Recorded from testnet schedule 0.0.11727810 (04.12): the mirror node sends public_key_prefix as base64.
    const recorded = { schedule_id: "0.0.11727810", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "101.1", consensus_timestamp: "100.0", signatures: [{ public_key_prefix: "Ak/iKxxA6pcbmc0nJ2r141/QEzEWebMPv05Hegnexa7m", type: "ECDSA_SECP256K1" }], transaction_body: "x" };
    const schedule = await new MirrorClient("https://mirror.example", (async () => response(recorded)) as typeof fetch).getSchedule("0.0.11727810");
    expect(schedule!.signaturePublicKeyPrefixes).toEqual([Buffer.from("Ak/iKxxA6pcbmc0nJ2r141/QEzEWebMPv05Hegnexa7m", "base64").toString("hex")]);
    expect(schedule!.signaturePublicKeyPrefixes[0]).toMatch(/^02[0-9a-f]{64}$/);
  });
  it("rejects invalid schedule ids without making a request and encodes valid ids", async () => {
    let calls = 0; const request = async () => { calls += 1; return response({}, 404); };
    const client = new MirrorClient("https://mirror.example", request as typeof fetch);
    await expect(client.getSchedule("../0.0.7")).resolves.toBeNull();
    await expect(client.getSchedule("0.0.7")).resolves.toBeNull();
    expect(calls).toBe(1);
  });
  it("reads the treasury HBAR balance through the account-filtered balances endpoint", async () => {
    let seen = ""; const request = async (input: string | URL | Request) => { seen = String(input); return response({ balances: [{ account: "0.0.7", balance: 123456 }] }); };
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).treasuryBalanceTinybar("0.0.7")).resolves.toBe(123456n);
    expect(seen).toContain("/api/v1/balances?account.id=0.0.7");
  });
  it("reads any account HBAR balance through the shared balance method", async () => {
    const client = new MirrorClient("https://mirror.example", (async () => response({ balances: [{ account: "0.0.9", balance: 42 }] })) as typeof fetch);
    await expect(client.accountBalanceTinybar("0.0.9")).resolves.toBe(42n);
  });
  it("queries the proposer and keeps only treasury-paid open schedules", async () => {
    const seen: string[] = [];
    const request = async (input: string | URL | Request) => {
      const path = String(input); seen.push(path);
      if (path.includes("page=2")) return response({ schedules: [{ schedule_id: "open-2", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "101.1", consensus_timestamp: "100.1", signatures: [], transaction_body: "x" }], links: { next: null } });
      return response({ schedules: [
        { schedule_id: "open-1", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "101.1", consensus_timestamp: "101.0", signatures: [], transaction_body: "x" },
        { schedule_id: "executed", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "101.1", consensus_timestamp: "101.0", executed_timestamp: "99.0", signatures: [], transaction_body: "x" },
        { schedule_id: "deleted", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "101.1", consensus_timestamp: "101.0", deleted: true, signatures: [], transaction_body: "x" },
        { schedule_id: "expired", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "100.0", consensus_timestamp: "101.0", signatures: [], transaction_body: "x" },
        { schedule_id: "other-payer", payer_account_id: "0.0.99", creator_account_id: "0.0.8", expiration_time: "101.1", consensus_timestamp: "101.0", signatures: [], transaction_body: "x" },
      ], links: { next: "/api/v1/schedules?page=2" } });
    };
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).listOpenTreasurySchedules("0.0.7", "0.0.8", 100n)).resolves.toEqual(["open-1", "open-2"]);
    expect(seen[0]).toContain("account.id=0.0.8");
    expect(seen[0]).toContain("order=desc");
    expect(seen).toHaveLength(2);
  });

  it("uses the recorded proposer response and stops before stale pages", async () => {
    const recorded = JSON.parse(readFileSync(new URL("./__fixtures__/schedules-by-proposer.json", import.meta.url), "utf8"));
    const seen: string[] = [];
    const request = async (input: string | URL | Request) => { seen.push(String(input)); return response({ ...recorded, links: { next: null } }); };
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).listOpenTreasurySchedules("0.0.11716692", "0.0.11597533", 1796320200n)).resolves.toEqual([]);
    expect(seen[0]).toContain("account.id=0.0.11597533");
    expect(seen[0]).toContain("order=desc");
  });

  it("stops pagination after the one-hour proposer window", async () => {
    const seen: string[] = [];
    const request = async (input: string | URL | Request) => {
      seen.push(String(input));
      return response({ schedules: [{ schedule_id: "old", payer_account_id: "0.0.7", creator_account_id: "0.0.8", expiration_time: "5001.1", consensus_timestamp: "0.0", signatures: [], transaction_body: "x" }], links: { next: "/api/v1/schedules?page=2" } });
    };
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).listOpenTreasurySchedules("0.0.7", "0.0.8", 5000n)).resolves.toEqual(["old"]);
    expect(seen).toHaveLength(1);
  });

  it("sums only successful rolling-window debits from the treasury", async () => {
    let seen = ""; const request = async (input: string | URL | Request) => { seen = String(input); return response({ transactions: [
      { result: "SUCCESS", consensus_timestamp: "100000.1", transfers: [{ account: "0.0.7", amount: -10 }, { account: "0.0.7", amount: -2 }, { account: "0.0.8", amount: 12 }] },
      { result: "SUCCESS", consensus_timestamp: "100000.2", transfers: [{ account: "0.0.7", amount: 9 }] },
      { result: "FAIL_INVALID", consensus_timestamp: "100000.3", transfers: [{ account: "0.0.7", amount: -100 }] },
      { result: "SUCCESS", consensus_timestamp: "13599.9", transfers: [{ account: "0.0.7", amount: -200 }] },
    ], links: { next: null } }); };
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).treasuryOutflowLast24hTinybar("0.0.7", 100000n)).resolves.toBe(12n);
    expect(seen).toContain("type=debit"); expect(seen).toContain("result=success");
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).treasuryDebitsLast24h("0.0.7", 100000n)).resolves.toEqual([{ atSec: 100000, tinybar: 12n }]);
  });

  it("finds the create receipt by transaction id and ignores scheduled children", async () => {
    let seen = ""; const request = async (input: string | URL | Request) => { seen = String(input); return response({ transactions: [
      { name: "CONTRACTCALL", scheduled: true, result: "SUCCESS", entity_id: "0.0.1" },
      { name: "SCHEDULECREATE", scheduled: false, nonce: 0, result: "SUCCESS", entity_id: "0.0.11", consensus_timestamp: "100.2" },
    ] }); };
    const sdkTransactionId = new HederaProposerLedger(undefined as never, "0.0.8", undefined as never, "0.0.1", "0.0.2").newTransactionId();
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).transactionById(sdkTransactionId)).resolves.toEqual({ result: "SUCCESS", scheduleId: "0.0.11", consensusTimestamp: "100.2" });
    expect(sdkTransactionId).toContain("@"); expect(seen).toContain("/0.0.8-"); expect(seen).not.toContain("@");
  });
  it("reads the executed scheduled call result by the schedule execution timestamp", async () => {
    const recorded = JSON.parse(readFileSync(new URL("./__fixtures__/executed-scheduled-transaction.json", import.meta.url), "utf8")); let seen = "";
    const client = new MirrorClient("https://mirror.example", (async (input: string | URL | Request) => { seen = String(input); return response(recorded); }) as typeof fetch);
    await expect(client.scheduledInnerResultAt("1796320178.114330947")).resolves.toBe("SUCCESS");
    expect(seen).toContain("timestamp=1796320178.114330947");
  });
  it("accepts only accounts whose creating transaction id starts with the sponsor account", async () => {
    const request = async (input: string | URL | Request) => String(input).includes("/accounts/")
      ? response({ created_timestamp: "1796319785.877091084" })
      : response({ transactions: [{ transaction_id: "0.0.11597533-1796319778-183745542" }] });
    const client = new MirrorClient("https://mirror.example", request as typeof fetch);
    await expect(client.payerWasCreatedBy("0.0.11716692", "0.0.11597533")).resolves.toBe(true);
    await expect(client.payerWasCreatedBy("0.0.11716692", "0.0.9")).resolves.toBe(false);
  });
  it("returns a typed simulation revert for HTTP 400 and throws transport failures", async () => {
    const reverted = new MirrorClient("https://mirror.example", (async () => response({ _status: { messages: [{ message: "CONTRACT_REVERT_EXECUTED" }] } }, 400)) as typeof fetch);
    await expect(reverted.simulateContractCall({ from: "0x1", to: "0x2", valueTinybar: 1n, data: "0x00" })).resolves.toEqual({ ok: false, reason: "CONTRACT_REVERT_EXECUTED" });
    const unavailable = new MirrorClient("https://mirror.example", (async () => response({}, 503)) as typeof fetch);
    await expect(unavailable.simulateContractCall({ from: "0x1", to: "0x2", valueTinybar: 1n, data: "0x00" })).rejects.toThrow("mirror 503");
  });
  it("sends the simulation value as a JSON number, which the mirror requires", async () => {
    let sent: unknown;
    const client = new MirrorClient("https://mirror.example", (async (_input: string | URL | Request, init?: RequestInit) => { sent = JSON.parse(String(init?.body)); return response({ result: "0x" }); }) as typeof fetch);
    await expect(client.simulateContractCall({ from: "0x1", to: "0x2", valueTinybar: 100_000_000n, data: "0x00" })).resolves.toEqual({ ok: true });
    expect((sent as { value: unknown }).value).toBe(100_000_000);
  });
  it("throws on a 400 the mirror could not parse instead of reporting a simulation revert", async () => {
    const badRequest = new MirrorClient("https://mirror.example", (async () => response({ _status: { messages: [{ message: "Bad Request", detail: "JSON parse error: Cannot coerce String value" }] } }, 400)) as typeof fetch);
    await expect(badRequest.simulateContractCall({ from: "0x1", to: "0x2", valueTinybar: 1n, data: "0x00" })).rejects.toThrow("simulation request rejected (Bad Request)");
  });

  it("reads a topic submit key in both mirror encodings", async () => {
    const submitKey = "02" + "a".repeat(64);
    const encoded = `3a21${submitKey}`;
    const protobuf = new MirrorClient("https://mirror.example", (async () => response({ submit_key: { _type: "ProtobufEncoded", key: encoded } })) as typeof fetch);
    const direct = new MirrorClient("https://mirror.example", (async () => response({ submit_key: { _type: "ECDSA_SECP256K1", key: submitKey } })) as typeof fetch);
    await expect(protobuf.topicSubmitKey("0.0.7")).resolves.toBe(submitKey);
    await expect(direct.topicSubmitKey("0.0.7")).resolves.toBe(submitKey);
  });

  it("decodes the recorded protobuf treasury threshold key and matches the live committee", async () => {
    const request = async () => response(treasuryAccount);
    const key = await new MirrorClient("https://mirror.example", request as typeof fetch).accountKey("0.0.11716692");
    const committee = [
      "024ccb19f5f8a4620465e0b50e56494eb023a7cc1224bbec588750648e18a36a4f",
      "0246bbc43ae9994f07b9a5e609b38ae11f01ebb7b1fdc58f023a4e52aa0afaa57c",
      "02eb6a24d9cd1dfd7b391461c9f0fc115ab355bd67934869bba7ed7867fece8637",
    ];
    expect(key).toEqual({ kind: "threshold", threshold: 2, keys: committee });
    expect(checkCommitteeMatchesTreasury(committee, key)).toEqual({ ok: true });
  });

  it.each([
    ["ED25519 threshold member", (key: any) => { key.thresholdKey.keys.keys[0] = { ed25519: Buffer.from("00", "hex") }; }],
    ["nested key list", (key: any) => { key.thresholdKey.keys.keys[0] = { keyList: { keys: [] } }; }],
    ["unknown protobuf field", (key: any) => { key.$unknowns = [Buffer.from([0x98, 0x06, 0x01])]; }],
  ])("rejects an unsupported %s in the account key", async (_name, mutate) => {
    const request = async () => response(protobufAccount(mutate));
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch).accountKey("0.0.11716692")).rejects.toThrow();
  });

  it("rejects malformed list data and consensus timestamps", async () => {
    const invalidList = async () => response({ schedules: {}, links: { next: null } });
    await expect(new MirrorClient("https://mirror.example", invalidList as typeof fetch).listOpenTreasurySchedules("0.0.7", "0.0.8", 100n)).rejects.toThrow("mirror schedules is not an array");
    const invalidTimestamp = async () => response({ transactions: [{ result: "SUCCESS", consensus_timestamp: "not-a-timestamp", transfers: [] }], links: { next: null } });
    await expect(new MirrorClient("https://mirror.example", invalidTimestamp as typeof fetch).treasuryOutflowLast24hTinybar("0.0.7", 100n)).rejects.toThrow("mirror consensus_timestamp is invalid");
  });

  it("times out mirror requests", async () => {
    const request = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => await new Promise((_, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) reject(signal.reason);
      else signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch, { timeoutMs: 1 }).getSchedule("0.0.7")).rejects.toThrow();
  });

  it("rejects pagination beyond its configured page limit", async () => {
    const request = async () => response({ schedules: [], links: { next: "/api/v1/schedules?page=2" } });
    await expect(new MirrorClient("https://mirror.example", request as typeof fetch, { pageLimit: 1 }).listOpenTreasurySchedules("0.0.7", "0.0.8", 100n)).rejects.toThrow("mirror pagination exceeded 1 pages");
  });
});
