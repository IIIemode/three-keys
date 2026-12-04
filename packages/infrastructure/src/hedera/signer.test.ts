import { describe, expect, it } from "vitest";
import { createTestnetAgentClient, receiptStatusWithoutValidation } from "./signer.js";

describe("signer receipts and keys", () => {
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
