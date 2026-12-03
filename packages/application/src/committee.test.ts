import { describe, expect, it } from "vitest";
import { checkCommitteeMatchesTreasury } from "./committee.js";

const a = "02" + "a".repeat(64);
const b = "03" + "b".repeat(64);
const c = "02" + "c".repeat(64);
const key = (threshold = 2, keys = [a, b, c]) => ({ kind: "threshold" as const, threshold, keys });

describe("checkCommitteeMatchesTreasury", () => {
  it("accepts equal key sets in a different order", () => expect(checkCommitteeMatchesTreasury([c, a.toUpperCase(), b], key())).toEqual({ ok: true }));
  it("rejects one swapped committee key", () => expect(checkCommitteeMatchesTreasury([a, b, "02" + "d".repeat(64)], key()).ok).toBe(false));
  it("rejects threshold one", () => expect(checkCommitteeMatchesTreasury([a, b, c], key(1)).ok).toBe(false));
  it("rejects threshold three", () => expect(checkCommitteeMatchesTreasury([a, b, c], key(3)).ok).toBe(false));
  it("rejects four treasury keys", () => expect(checkCommitteeMatchesTreasury([a, b, c], key(2, [a, b, c, "03" + "d".repeat(64)])).ok).toBe(false));
  it("rejects a single treasury key", () => expect(checkCommitteeMatchesTreasury([a, b, c], { kind: "single", key: a }).ok).toBe(false));
  it("rejects duplicate member keys", () => expect(checkCommitteeMatchesTreasury([a, a, c], key()).ok).toBe(false));
  it("rejects malformed hexadecimal", () => expect(checkCommitteeMatchesTreasury([a, b, "not-a-key"], key()).ok).toBe(false));
});
