import { describe, expect, it } from "vitest";
import { Client, PrivateKey } from "@hiero-ledger/sdk";
import { canonicalHeartbeatPayload, parseHeartbeatEnvelope } from "@three-keys/domain";
import { HederaVerdictVerifier } from "./verdictVerifier.js";
import { HederaHeartbeatTopic } from "./heartbeatTopic.js";

describe("HederaHeartbeatTopic", () => {
  it("publishes the clock-built canonical payload with a verifiable agent signature", async () => {
    const key = PrivateKey.generateECDSA(); let message = "";
    const topic = new HederaHeartbeatTopic({} as Client, "0.0.123", key, "claude", { nowMs: () => 123 }, async (value) => { message = value; return "SUCCESS"; });
    await topic.beat();
    const envelope = parseHeartbeatEnvelope(JSON.parse(message));
    expect(envelope).toEqual({ payload: { kind: "heartbeat", agent: "claude", atMs: 123 }, sig: expect.any(String) });
    expect(new HederaVerdictVerifier().verify(key.publicKey.toStringRaw(), canonicalHeartbeatPayload(envelope!.payload), envelope!.sig)).toBe(true);
  });

  it("rejects a non-SUCCESS receipt", async () => {
    const topic = new HederaHeartbeatTopic({} as Client, "0.0.123", PrivateKey.generateECDSA(), "claude", { nowMs: () => 1 }, async () => "FAIL_INVALID");
    await expect(topic.beat()).rejects.toThrow("heartbeat topic receipt FAIL_INVALID");
  });
});
