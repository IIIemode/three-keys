import { describe, expect, it } from "vitest";
import { Client, PrivateKey } from "@hiero-ledger/sdk";
import { HederaVerdictTopic, verdictReceiptIsSuccess } from "./verdictTopic.js";

describe("verdict topic receipt", () => {
  it("refuses a non-SUCCESS receipt before Deliberate can sign", () => {
    expect(verdictReceiptIsSuccess("SUCCESS")).toBe(true);
    expect(verdictReceiptIsSuccess("FAIL_INVALID")).toBe(false);
  });
  it("refuses a non-SUCCESS receipt from the publish path", async () => {
    const topic = new HederaVerdictTopic({} as Client, "0.0.123", { sign: () => new Uint8Array(64) } as unknown as PrivateKey, async () => "FAIL_INVALID");
    await expect(topic.publish({ v: 1, agent: "agent", pitchId: "pitch", scheduleId: "0.0.123", bodyHash: "a".repeat(64), vote: "no", reasons: ["policy"], atMs: 1 })).rejects.toThrow("verdict topic receipt FAIL_INVALID");
  });
});
