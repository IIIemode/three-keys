import { describe, expect, it } from "vitest";
import { createTestnetAgentClient, signerStatusMeansSigned } from "./signer.js";

describe("signer status mapping", () => {
  it.each(["SUCCESS", "NO_NEW_VALID_SIGNATURES", "SCHEDULE_ALREADY_EXECUTED"])("treats %s as a durable vote", (status) => expect(signerStatusMeansSigned(status)).toBe(true));
  it("does not treat a deleted schedule as signed", () => expect(signerStatusMeansSigned("SCHEDULE_ALREADY_DELETED")).toBe(false));
  it("never echoes malformed key text in a parse failure", () => {
    const secretLikeInput = "not-a-key-value-that-must-not-appear";
    expect(() => createTestnetAgentClient("0.0.123", secretLikeInput)).toThrow("agent key file is not a valid ECDSA key");
    try { createTestnetAgentClient("0.0.123", secretLikeInput); } catch (error) { expect(String(error)).not.toContain(secretLikeInput); }
  });
});
