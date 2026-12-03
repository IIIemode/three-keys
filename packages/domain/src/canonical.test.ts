import { describe, expect, it } from "vitest";
import { canonicalJson, hashCanonical, sha256Hex } from "./canonical.js";

describe("canonicalJson", () => {
  it("protects key order independence", () => {
    expect(hashCanonical({ b: 2, a: 1 })).toBe(hashCanonical({ a: 1, b: 2 }));
  });

  it("protects bigint serialization", () => {
    expect(canonicalJson({ amount: 123n })).toBe('{"amount":"123"}');
  });

  it("protects nested array order", () => {
    expect(canonicalJson({ z: [true, { b: null, a: "x" }] })).toBe('{"z":[true,{"a":"x","b":null}]}');
  });

  it("rejects NaN", () => {
    expect(() => canonicalJson(Number.NaN)).toThrow();
  });

  it("rejects undefined array elements", () => {
    expect(() => canonicalJson([undefined])).toThrow();
  });

  it("pins a known sha256 encoding", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
