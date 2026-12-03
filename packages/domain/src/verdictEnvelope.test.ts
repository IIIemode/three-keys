import { describe, expect, it } from "vitest";
import { MAX_REASONS_JSON_BYTES } from "./verdict.js";
import { canonicalVerdictPayload, envelopeFits } from "./verdictEnvelope.js";

describe("verdict envelope", () => {
  it("fits the largest legal verdict in one HCS message", () => {
    const reasons = ["a".repeat(181), "b".repeat(181), "c".repeat(182)];
    expect(new TextEncoder().encode(JSON.stringify(reasons)).length).toBe(MAX_REASONS_JSON_BYTES);
    const payload = canonicalVerdictPayload({
      v: 1, agent: "a".repeat(64), pitchId: "p".repeat(64), scheduleId: `0.0.${"9".repeat(19)}`,
      bodyHash: "f".repeat(64), vote: "yes", reasons, atMs: 9_999_999_999_999,
    });
    expect(envelopeFits(payload, "a".repeat(128))).toBe(true);
  });
});
