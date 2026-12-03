import { describe, expect, it } from "vitest";
import { createTestnetAgentClient, receiptStatusWithoutValidation, signerStatusMeansSigned } from "./signer.js";

describe("signer status mapping", () => {
  it.each(["SUCCESS", "NO_NEW_VALID_SIGNATURES", "SCHEDULE_ALREADY_EXECUTED"])("treats %s as a durable vote", (status) => expect(signerStatusMeansSigned(status)).toBe(true));
  it("does not treat a deleted schedule as signed", () => expect(signerStatusMeansSigned("SCHEDULE_ALREADY_DELETED")).toBe(false));
  it("returns a non-success receipt status without SDK validation throwing", async () => {
    const calls: boolean[] = [];
    const response = { getReceiptQuery: () => ({ setValidateStatus: (value: boolean) => { calls.push(value); return { execute: async () => ({ status: { toString: () => "SCHEDULE_ALREADY_EXECUTED" } }) }; } }) };
    await expect(receiptStatusWithoutValidation(response as never, undefined as never)).resolves.toBe("SCHEDULE_ALREADY_EXECUTED");
    expect(calls).toEqual([false]);
  });
  it("never echoes malformed key text in a parse failure", () => {
    const secretLikeInput = "not-a-key-value-that-must-not-appear";
    expect(() => createTestnetAgentClient("0.0.123", secretLikeInput)).toThrow("agent key file is not a valid ECDSA key");
    try { createTestnetAgentClient("0.0.123", secretLikeInput); } catch (error) { expect(String(error)).not.toContain(secretLikeInput); }
  });
});
