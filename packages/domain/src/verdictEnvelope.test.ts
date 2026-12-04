import { describe, expect, it } from "vitest";
import { MAX_REASONS_JSON_BYTES } from "./verdict.js";
import { canonicalVerdictPayload, envelopeFits, parseVerdictEnvelope } from "./verdictEnvelope.js";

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

describe("parseVerdictEnvelope", () => {
  const payload = { v: 1, agent: "claude", pitchId: "pitch-1234", scheduleId: "0.0.9", bodyHash: "a".repeat(64), vote: "no", reasons: ["PEG"], atMs: 1 };
  const sig = "b".repeat(128);
  it("accepts an exact envelope", () => expect(parseVerdictEnvelope({ payload, sig })).toEqual({ payload, sig }));
  it("accepts the bound's edge: three reasons of 200 characters each", () => {
    const edge = { ...payload, reasons: ["a".repeat(200), "b".repeat(200), "\u{1F600}".repeat(200)] };
    expect(parseVerdictEnvelope({ payload: edge, sig })).toEqual({ payload: edge, sig });
  });
  it.each([
    ["an extra top-level key", { payload, sig, extra: 1 }],
    ["an extra payload key", { payload: { ...payload, extra: 1 }, sig }],
    ["a vote other than yes or no", { payload: { ...payload, vote: "maybe" }, sig }],
    ["a signature that is not 128 hex chars", { payload, sig: "b".repeat(127) }],
    ["a fractional atMs", { payload: { ...payload, atMs: 1.5 }, sig }],
    ["non-string reasons", { payload: { ...payload, reasons: [1] }, sig }],
    ["no reasons", { payload: { ...payload, reasons: [] }, sig }],
    ["more than three reasons", { payload: { ...payload, reasons: ["a", "b", "c", "d"] }, sig }],
    ["a reason over 200 characters", { payload: { ...payload, reasons: ["r".repeat(201)] }, sig }],
    ["another envelope version", { payload: { ...payload, v: 2 }, sig }],
  ])("rejects %s", (_name, value) => expect(parseVerdictEnvelope(value)).toBeNull());
});
