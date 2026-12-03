import { PrivateKey } from "@hiero-ledger/sdk";
import { canonicalVerdictPayload } from "@three-keys/domain";
import { describe, expect, it } from "vitest";
import { HederaVerdictVerifier } from "./verdictVerifier.js";

describe("HederaVerdictVerifier", () => {
  it("verifies the exact canonical bytes signed by HederaVerdictTopic", () => {
    const key = PrivateKey.generateECDSA();
    const payload = { v: 1 as const, agent: "claude", pitchId: "pitch-1234", scheduleId: "0.0.7", bodyHash: "a".repeat(64), vote: "no" as const, reasons: ["risk"], atMs: 1 };
    const json = canonicalVerdictPayload(payload); const sig = Buffer.from(key.sign(new TextEncoder().encode(json))).toString("hex");
    expect(new HederaVerdictVerifier().verify(key.publicKey.toStringRaw(), json, sig)).toBe(true);
    expect(new HederaVerdictVerifier().verify(key.publicKey.toStringRaw(), `${json} `, sig)).toBe(false);
  });
});
