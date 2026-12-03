import { describe, expect, it } from "vitest";
import { decide, parseLlmVerdict } from "./verdict.js";
import { validInput } from "./policyFixture.js";

const yes = '{"vote":"yes","confidence":0.9,"reasons":["within policy"]}';
const no = '{"vote":"no","confidence":0.9,"reasons":["risk"]}';

describe("parseLlmVerdict", () => {
  it("accepts a valid yes", () => expect(parseLlmVerdict(yes)).toEqual({ vote: "yes", confidence: 0.9, reasons: ["within policy"] }));
  it("accepts one json fence", () => expect(parseLlmVerdict(`\`\`\`json\n${yes}\n\`\`\``).vote).toBe("yes"));
  it.each([
    ["empty text", ""], ["prose around JSON", `answer: ${yes}`], ["uppercase YES", '{"vote":"YES","confidence":0.9,"reasons":["x"]}'],
    ["confidence over one", '{"vote":"yes","confidence":1.5,"reasons":["x"]}'], ["four reasons", '{"vote":"yes","confidence":0.5,"reasons":["1","2","3","4"]}'],
    ["extra key", '{"vote":"yes","confidence":0.5,"reasons":["x"],"extra":true}'], ["two JSON objects", `${yes}${yes}`],
  ])("fails closed on %s", (_name, text) => {
    const parsed = parseLlmVerdict(text);
    expect(parsed.vote).toBe("no");
    expect(parsed.parseError).toBeTruthy();
  });
});

describe("decide", () => {
  it("rejects an LLM yes when policy is not ok", () => { const i = validInput(); i.body.gas = 0n; expect(decide(i, yes).vote).toBe("no"); });
  it("rejects an LLM no when policy is ok", () => expect(decide(validInput(), no).vote).toBe("no"));
  it("rejects a missing LLM verdict", () => expect(decide(validInput(), null).vote).toBe("no"));
  it("approves only policy ok plus LLM yes", () => expect(decide(validInput(), yes).vote).toBe("yes"));
  it("re-runs policy at sign time and rejects a newly stale quote", () => {
    const i = validInput(); i.nowMs = 1_060_001;
    expect(decide(i, yes).vote).toBe("no");
    expect(decide(i, yes).policy.violations.map((v) => v.code)).toContain("QUOTE_STALE");
  });
});
