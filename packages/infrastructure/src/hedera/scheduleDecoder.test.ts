import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MirrorSchedule } from "@three-keys/application";
import { toScheduledSwapBody } from "./scheduleDecoder.js";

const requireFromSdk = createRequire(createRequire(import.meta.url).resolve("@hiero-ledger/sdk"));
const { proto } = requireFromSdk("@hiero-ledger/proto") as { proto: any };

const raw = JSON.parse(readFileSync(new URL("./__fixtures__/schedule-0.0.11716779.json", import.meta.url), "utf8")) as Record<string, any>;
const fixture: MirrorSchedule = {
  scheduleId: raw.schedule_id, payerAccountId: raw.payer_account_id, creatorAccountId: raw.creator_account_id,
  memo: raw.memo, expirationSec: 1796320768n, waitForExpiry: raw.wait_for_expiry,
  executedTimestamp: raw.executed_timestamp, deleted: raw.deleted,
  signaturePublicKeyPrefixes: raw.signatures.map((signature: { public_key_prefix: string }) => signature.public_key_prefix),
  transactionBodyBase64: raw.transaction_body,
};

function encodedBody(mutator: (body: any) => void): string {
  const body = proto.SchedulableTransactionBody.decode(Buffer.from(fixture.transactionBodyBase64, "base64"));
  mutator(body);
  return Buffer.from(proto.SchedulableTransactionBody.encode(body).finish()).toString("base64");
}

describe("toScheduledSwapBody", () => {
  it("preserves every signed field from recorded schedule 0.0.11716779", () => {
    expect(toScheduledSwapBody(fixture)).toEqual({ body: {
      scheduleId: "0.0.11716779", payerAccountId: "0.0.11716692",
      contractEvmAddress: "0x0000000000000000000000000000000000004b40", functionSelector: "0x7ff36ab5",
      path: ["0x0000000000000000000000000000000000003ad2", "0x0000000000000000000000000000000000001549"],
      recipientEvmAddress: "0x0000000000000000000000000000000000b2c854",
      payableTinybar: 200000000n, maxTransactionFeeTinybar: 200000000n, amountOutMin: 4936032n,
      deadlineSec: 1796320767n, gas: 400000n, scheduleMemo: "s2-swap-mx7unbq7",
      expirationSec: 1796320768n, waitForExpiry: false, strictDecode: true,
    } });
  });

  it("marks appended calldata bytes as not strict without changing decoded arguments", () => {
    const result = toScheduledSwapBody({ ...fixture, transactionBodyBase64: "CICEr18a9wEKBBjAlgEQgLUYGICEr18i5QF/82q1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABLUWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAsshUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGsRrf8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADrSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFUkA" });
    expect(result).toHaveProperty("body.strictDecode", false);
  });

  it("rejects a cryptoTransfer schedulable body", () => {
    expect(toScheduledSwapBody({ ...fixture, transactionBodyBase64: "SgA=" })).toEqual({ error: "scheduled body is not contractCall" });
  });

  it("rejects custom fees in an encoded schedulable body", () => {
    expect(toScheduledSwapBody({ ...fixture, transactionBodyBase64: encodedBody((body) => { body.maxCustomFees = [{}]; }) })).toEqual({ error: "scheduled body has custom fees" });
  });

  it("rejects a schedule whose expiration is missing", () => {
    expect(toScheduledSwapBody({ ...fixture, expirationSec: null, transactionBodyBase64: encodedBody(() => {}) })).toEqual({ error: "schedule expiration is missing" });
  });

  it("rejects an encoded contract call without a numeric contract id", () => {
    expect(toScheduledSwapBody({ ...fixture, transactionBodyBase64: encodedBody((body) => { body.contractCall.contractID = null; }) })).toEqual({ error: "contract id is missing" });
  });

  it("rejects an encoded contract call whose selector cannot be decoded", () => {
    expect(toScheduledSwapBody({ ...fixture, transactionBodyBase64: encodedBody((body) => { body.contractCall.functionParameters = Buffer.from("deadbeef", "hex"); }) })).toEqual({ error: "contract ABI decoding failed" });
  });

  it.each([
    ["scheduled body", "scheduled body has unknown fields", (body: any) => { body.$unknowns = [Buffer.from([0x98, 0x06, 0x01])]; }],
    ["contract call", "contract call has unknown fields", (body: any) => { body.contractCall.$unknowns = [Buffer.from([0x98, 0x06, 0x01])]; }],
    ["contract id", "contract id has unknown fields", (body: any) => { body.contractCall.contractID.$unknowns = [Buffer.from([0x98, 0x06, 0x01])]; }],
  ])("rejects an encoded unknown field on the %s", (_name, error, mutate) => {
    expect(toScheduledSwapBody({ ...fixture, transactionBodyBase64: encodedBody(mutate) })).toEqual({ error });
  });

  it("rejects a contract identified only by an EVM address", () => {
    expect(toScheduledSwapBody({ ...fixture, transactionBodyBase64: encodedBody((body) => {
      body.contractCall.contractID = proto.ContractID.create({ evmAddress: Buffer.from("0000000000000000000000000000000000004b40", "hex") });
    }) })).toEqual({ error: "contract id is missing" });
  });
});
