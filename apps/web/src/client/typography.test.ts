// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { glue, keepGlued } from "./typography.js";

const show = (text: string): string => text.replace(/ /g, "_").replace(/‑/g, "~");

describe("glue", () => {
  it("keeps the hero heading's short words with the next word and 2-of-3 whole", () => {
    expect(show(glue("Three AIs from three labs hold a 2-of-3 key to a Hedera treasury. Convince two of them and the network pays.")))
      .toBe("Three AIs from_three labs hold a_2~of~3 key to_a_Hedera treasury. Convince two of_them and_the_network pays.");
  });
  it("keeps a number with its unit and a word with the dash after it", () => {
    expect(show(glue("Each visitor gets 0.2 HBAR and 30 accounts per day"))).toBe("Each visitor gets 0.2_HBAR and_30_accounts per_day");
    expect(show(glue("Your pitch: data stale - retrying"))).toBe("Your_pitch: data stale_- retrying");
  });
  it("caps a glued run so a heading fits a phone card, but never leaves an article or preposition at a line end", () => {
    const glued = glue("and so if it is the one");
    for (const run of glued.split(" ")) if (!/\b(the|a|an|of|to) /.test(run)) expect(run.length).toBeLessThanOrEqual(18);
    expect(glue("from the")).toBe("from the");
  });
  it("is idempotent", () => {
    for (const text of ["Three AIs from three labs hold a 2-of-3 key to a Hedera treasury.", "and so if it is the one and or but we they", "Get a testnet account first, then submit."]) expect(glue(glue(text))).toBe(glue(text));
  });
  it("leaves text without spaces and ids alone", () => {
    expect(glue("0.0.11725630")).toBe("0.0.11725630"); expect(glue("")).toBe("");
  });
});

describe("keepGlued", () => {
  it("glues text added later, and never touches a textarea", async () => {
    const root = document.createElement("div"); const area = document.createElement("textarea"); area.textContent = "a b"; root.append(area); document.body.append(root);
    keepGlued(root);
    const p = document.createElement("p"); p.textContent = "Pitch a swap"; root.append(p);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(p.textContent).toBe("Pitch a swap"); expect(area.textContent).toBe("a b");
  });
});
