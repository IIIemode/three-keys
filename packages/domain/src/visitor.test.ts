import { describe, expect, it } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { buildPitch, powIsValid, validCompressedSecp256k1 } from "./visitor.js";

describe("visitor rules", () => {
  it("builds the same closed pitch shape used by the CLI and browser", () => {
    expect(buildPitch("USDC", "1.2", "thesis", "pitch-12345678")).toEqual({ pitchId: "pitch-12345678", action: { kind: "swap", to: "USDC", amountTinybar: "120000000" }, thesis: "thesis" });
  });
  it("requires a real compressed secp256k1 point", () => {
    expect(validCompressedSecp256k1(Array.from(secp256k1.getPublicKey(new Uint8Array(32).fill(1), true), (byte) => byte.toString(16).padStart(2, "0")).join(""))).toBe(true);
    expect(validCompressedSecp256k1(`02${"00".repeat(32)}`)).toBe(false);
  });
  it("checks each leading proof-of-work bit", () => {
    let nonce = 0; while (!powIsValid("salt", "02" + "11".repeat(32), String(nonce), 8)) nonce += 1;
    expect(powIsValid("salt", "02" + "11".repeat(32), String(nonce), 8)).toBe(true);
    expect(powIsValid("salt", "02" + "11".repeat(32), String(nonce), 256)).toBe(false);
  });
});
