import { describe, expect, it } from "vitest";
import { tally } from "./quorum.js";

const members = ["a", "b", "c"];
const id = "0.0.123";
const hash = "hash";
const verdict = (member: string, vote: "yes" | "no", scheduleId = id, bodyHash = hash) => ({ member, vote, scheduleId, bodyHash });

describe("tally", () => {
  it("rejects at two no votes", () => expect(tally(members, [verdict("a", "no"), verdict("b", "no")], id, hash).outcome).toBe("rejected"));
  it("stays pending at one yes and one no", () => expect(tally(members, [verdict("a", "yes"), verdict("b", "no")], id, hash).outcome).toBe("pending"));
  it("ignores a non-member", () => expect(tally(members, [verdict("x", "yes"), verdict("a", "yes")], id, hash)).toMatchObject({ yes: 1, outcome: "pending" }));
  it("ignores a verdict for another schedule", () => expect(tally(members, [verdict("a", "yes", "other")], id, hash)).toMatchObject({ yes: 0, no: 0 }));
  it("ignores a verdict for another body", () => expect(tally(members, [verdict("a", "yes", id, "other")], id, hash)).toMatchObject({ yes: 0, no: 0 }));
  it("counts duplicate members once with first verdict winning", () => expect(tally(members, [verdict("a", "no"), verdict("a", "yes"), verdict("b", "yes")], id, hash)).toMatchObject({ yes: 1, no: 1, outcome: "pending" }));
  it("approves at two yes votes", () => expect(tally(members, [verdict("a", "yes"), verdict("b", "yes")], id, hash).outcome).toBe("approved"));
});
