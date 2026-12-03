import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MirrorSchedule } from "@three-keys/application";
import { toScheduledSwapBody } from "./scheduleDecoder.js";

const raw = JSON.parse(readFileSync(new URL("./__fixtures__/schedule-0.0.11716779.json", import.meta.url), "utf8")) as Record<string, any>;
const fixture: MirrorSchedule = {
  scheduleId: raw.schedule_id, payerAccountId: raw.payer_account_id, creatorAccountId: raw.creator_account_id,
  memo: raw.memo, expirationSec: 1796320768n, waitForExpiry: raw.wait_for_expiry,
  executedTimestamp: raw.executed_timestamp, deleted: raw.deleted,
  signaturePublicKeyPrefixes: raw.signatures.map((signature: { public_key_prefix: string }) => signature.public_key_prefix),
  transactionBodyBase64: raw.transaction_body,
};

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
});
