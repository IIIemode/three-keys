import { describe, expect, it } from "vitest";
import { HmacChallenges } from "./challenge.js";

const input = (c: { id: string; salt: string; expiresAt: number; mac: string }) => ({ challengeId: c.id, salt: c.salt, expiresAt: c.expiresAt, mac: c.mac });

describe("HmacChallenges", () => {
  it("issues a challenge it later recognizes as its own, valid for five minutes", () => {
    const challenges = new HmacChallenges(() => 1_000_000); const issued = challenges.issue(18);
    expect(issued).toMatchObject({ bits: 18, serverTimeMs: 1_000_000, expiresAt: 1_300_000 }); expect(challenges.authentic(input(issued))).toBe(true);
  });
  it("rejects any tampered field", () => {
    const challenges = new HmacChallenges(() => 1); const issued = challenges.issue(18);
    expect(challenges.authentic({ ...input(issued), salt: "other" })).toBe(false); expect(challenges.authentic({ ...input(issued), expiresAt: issued.expiresAt + 1 })).toBe(false); expect(challenges.authentic({ ...input(issued), challengeId: "x" })).toBe(false);
  });
  it("rejects a challenge issued under another secret, as after a restart", () => {
    const issued = new HmacChallenges(() => 1).issue(18); expect(new HmacChallenges(() => 1).authentic(input(issued))).toBe(false);
  });
  it("rejects malformed input of the wrong type without throwing", () => {
    const challenges = new HmacChallenges(() => 1);
    expect(challenges.authentic({ challengeId: 1, salt: "s", expiresAt: 1, mac: "zz" } as never)).toBe(false); expect(challenges.authentic({ challengeId: "a", salt: "s", expiresAt: "1", mac: "00".repeat(32) } as never)).toBe(false);
  });
  it("remembers a used id until its expiry and then forgets it", () => {
    let now = 0; const challenges = new HmacChallenges(() => now); challenges.markUsed("a", 100); expect(challenges.used("a")).toBe(true);
    now = 200; challenges.markUsed("b", 400); expect(challenges.used("a")).toBe(false); expect(challenges.used("b")).toBe(true);
  });
});
