import { describe, expect, it } from "vitest";
import { parsePitch } from "./action.js";

const valid = { pitchId: "pitch-1234", action: { kind: "swap", to: "USDC", amountTinybar: "123" }, thesis: "A thesis" };

describe("parsePitch", () => {
  it("accepts the closed valid pitch schema", () => {
    expect(parsePitch(valid)).toEqual({ pitchId: "pitch-1234", action: { kind: "swap", to: "USDC", amountTinybar: 123n }, thesis: "A thesis" });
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
  ])("%s", (_name, raw) => {
    expect(parsePitch(raw)).toHaveProperty("error");
  });
});
