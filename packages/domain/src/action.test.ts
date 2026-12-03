import { describe, expect, it } from "vitest";
import { MAX_THESIS_UTF8_BYTES, parsePitch } from "./action.js";

const valid = { pitchId: "pitch-1234", action: { kind: "swap", to: "USDC", amountTinybar: "123" }, thesis: "A thesis" };

describe("parsePitch", () => {
  it("accepts the closed valid pitch schema", () => {
    expect(parsePitch(valid)).toEqual({ pitchId: "pitch-1234", action: { kind: "swap", to: "USDC", amountTinybar: 123n }, thesis: "A thesis" });
  });

  it("keeps the largest legal request JSON within one HCS chunk", () => {
    const thesis = `${'"'.repeat(233)}${"x".repeat(MAX_THESIS_UTF8_BYTES - 2 - 233 * 2)}`;
    expect(new TextEncoder().encode(JSON.stringify(thesis))).toHaveLength(MAX_THESIS_UTF8_BYTES);
    const request = { pitchId: "a".repeat(64), action: { kind: "swap", to: "SAUCE", amountTinybar: "9".repeat(30) }, thesis };
    expect(parsePitch(request)).not.toHaveProperty("error");
    expect(new TextEncoder().encode(JSON.stringify(request)).byteLength).toBeLessThanOrEqual(1024);
    expect(parsePitch({ ...request, thesis: `${thesis}x` })).toHaveProperty("error");
  });

  it.each([
    ["rejects non-object pitches", null],
    ["rejects unknown top-level keys", { ...valid, extra: true }],
    ["rejects invalid pitch ids", { ...valid, pitchId: "UPPERCASE" }],
    ["rejects unknown action keys", { ...valid, action: { ...valid.action, extra: true } }],
    ["rejects actions outside swap", { ...valid, action: { ...valid.action, kind: "send" } }],
    ["rejects unwhitelisted targets", { ...valid, action: { ...valid.action, to: "ETH" } }],
    ["rejects numeric amounts", { ...valid, action: { ...valid.action, amountTinybar: 123 } }],
    ["rejects negative amounts", { ...valid, action: { ...valid.action, amountTinybar: "-1" } }],
    ["rejects zero amounts", { ...valid, action: { ...valid.action, amountTinybar: "0" } }],
    ["rejects leading-zero amounts", { ...valid, action: { ...valid.action, amountTinybar: "01" } }],
    ["rejects plus-signed amounts", { ...valid, action: { ...valid.action, amountTinybar: "+1" } }],
    ["rejects exponent amounts", { ...valid, action: { ...valid.action, amountTinybar: "1e3" } }],
    ["rejects amounts longer than 30 digits", { ...valid, action: { ...valid.action, amountTinybar: "1".repeat(31) } }],
    ["rejects empty theses", { ...valid, thesis: "" }],
    ["rejects theses over 500 code points", { ...valid, thesis: "x".repeat(501) }],
    ["rejects theses whose JSON UTF-8 encoding exceeds the HCS budget", { ...valid, thesis: "\"".repeat(350) }],
  ])("%s", (_name, raw) => {
    expect(parsePitch(raw)).toHaveProperty("error");
  });
});
