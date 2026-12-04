import { describe, expect, it } from "vitest";
import { ServiceError } from "./errors.js";
import type { DecodedRelay } from "./ports.js";
import { Relay } from "./relay.js";
import { SlidingWindowLimiter } from "./rateLimiter.js";

const NOW = 1_000_000_000_000;
const pitch = (amount = "100000000", extra: Record<string, unknown> = {}) => ({ pitchId: "pitch-abcdefgh", action: { kind: "swap", to: "USDC", amountTinybar: amount }, thesis: "test", ...extra });
const bytes = (value: unknown) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
const decoded = (over: Partial<DecodedRelay> = {}): DecodedRelay => ({ topicId: "0.0.7", message: bytes(pitch()), chunked: false, payer: "0.0.8", transactionId: "0.0.8@1.1", ...over });

function harness(options: { decoded?: DecodedRelay | (() => DecodedRelay); sponsored?: boolean; hold?: boolean; perHour?: number } = {}) {
  const submitted: Uint8Array[] = []; const gates: Array<() => void> = [];
  const relay = new Relay({
    decoder: { decode: () => typeof options.decoded === "function" ? options.decoded() : options.decoded ?? decoded() },
    ledger: { submit: async (input) => { if (options.hold) await new Promise<void>((resolve) => gates.push(resolve)); submitted.push(input); return { transactionId: "0.0.8@1.1", sequence: submitted.length }; } },
    visitors: { hasAccount: async (id) => options.sponsored !== false && id === "0.0.8" }, perIp: new SlidingWindowLimiter(options.perHour ?? 20, 3_600_000),
    requestsTopic: () => "0.0.7", pitchMinTinybar: 100_000_000n, pitchMaxTinybar: 200_000_000n, nowMs: () => NOW,
  });
  return { relay, submitted, gates };
}
const rejection = async (promise: Promise<unknown>): Promise<ServiceError> => { try { await promise; } catch (error) { return error as ServiceError; } throw new Error("expected a rejection"); };
const input = new Uint8Array([1, 2, 3]);

describe("Relay checks", () => {
  it("forwards the visitor's exact bytes for a valid pitch from a sponsored payer", async () => {
    const h = harness(); await expect(h.relay.submit(input, "203.0.113.9")).resolves.toEqual({ transactionId: "0.0.8@1.1", sequence: 1 }); expect(h.submitted).toEqual([input]);
  });
  it("lets the decoder's refusal (not an HCS message, differing node bodies) stop everything", async () => {
    const h = harness({ decoded: () => { throw new ServiceError("transaction is not an HCS message", 400); } });
    expect(await rejection(h.relay.submit(input, null))).toMatchObject({ status: 400 }); expect(h.submitted).toEqual([]);
  });
  it("rejects a message for another topic", async () => {
    const h = harness({ decoded: decoded({ topicId: "0.0.99" }) });
    expect(await rejection(h.relay.submit(input, null))).toMatchObject({ status: 400, message: "wrong topic" }); expect(h.submitted).toEqual([]);
  });
  it("rejects a chunked message", async () => {
    const h = harness({ decoded: decoded({ chunked: true }) });
    expect(await rejection(h.relay.submit(input, null))).toMatchObject({ status: 400, message: "message must be a single chunk of at most 1024 bytes" }); expect(h.submitted).toEqual([]);
  });
  it("rejects a message above 1024 bytes", async () => {
    const h = harness({ decoded: decoded({ message: bytes(pitch("100000000", { thesis: "x".repeat(1100) })) }) });
    expect(await rejection(h.relay.submit(input, null))).toMatchObject({ status: 400, message: "message must be a single chunk of at most 1024 bytes" }); expect(h.submitted).toEqual([]);
  });
  it("rejects a payload that is not JSON", async () => {
    const h = harness({ decoded: decoded({ message: bytes("not json") }) });
    expect(await rejection(h.relay.submit(input, null))).toMatchObject({ status: 400, message: "pitch is not JSON" });
  });
  it("rejects JSON that is not a valid pitch", async () => {
    const h = harness({ decoded: decoded({ message: bytes(pitch("100000000", { extra: 1 })) }) });
    expect(await rejection(h.relay.submit(input, null))).toMatchObject({ status: 400, message: "pitch is invalid: pitch must be an object with only pitchId, action and thesis" });
  });
  it("names the parser's own reason for an invalid pitch and never echoes the visitor's input", async () => {
    const h = harness({ decoded: decoded({ message: bytes({ ...pitch(), pitchId: "<b>VISITOR-TEXT</b>" }) }) });
    const error = await rejection(h.relay.submit(input, null));
    expect(error).toMatchObject({ status: 400, message: "pitch is invalid: pitchId must be 8-64 lowercase letters, digits or hyphens" });
    expect(error.message).not.toContain("VISITOR-TEXT");
  });
  it("rejects an amount below the minimum", async () => {
    const h = harness({ decoded: decoded({ message: bytes(pitch("99999999")) }) });
    expect(await rejection(h.relay.submit(input, null))).toMatchObject({ status: 400, message: "pitch amount is out of range" });
  });
  it("rejects an amount above the maximum", async () => {
    const h = harness({ decoded: decoded({ message: bytes(pitch("200000001")) }) });
    expect(await rejection(h.relay.submit(input, null))).toMatchObject({ status: 400, message: "pitch amount is out of range" });
  });
  it("answers 403 for a payer the sponsor did not create", async () => {
    const h = harness({ sponsored: false });
    expect(await rejection(h.relay.submit(input, null))).toMatchObject({ status: 403 }); expect(h.submitted).toEqual([]);
  });
  it("limits each client address per hour", async () => {
    const h = harness({ perHour: 2 }); await h.relay.submit(input, "203.0.113.9"); await h.relay.submit(input, "203.0.113.9");
    expect(await rejection(h.relay.submit(input, "203.0.113.9"))).toMatchObject({ status: 429, message: "relay limit" });
    await expect(h.relay.submit(input, "203.0.113.10")).resolves.toBeDefined();
  });
  it("sends at most two transactions at once", async () => {
    const h = harness({ hold: true, perHour: 100 }); const one = h.relay.submit(input, "198.51.100.1"); const two = h.relay.submit(input, "198.51.100.2");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await rejection(h.relay.submit(input, "198.51.100.3"))).toMatchObject({ status: 429, message: "relay busy" });
    h.gates.splice(0).forEach((open) => open()); await Promise.all([one, two]);
  });
});
