import { describe, expect, it } from "vitest";
import { decide, MAX_REASONS_JSON_BYTES, parseLlmVerdict } from "./verdict.js";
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
    ["duplicate schema key", '{"vote":"no","confidence":0.5,"reasons":["x"],"vote":"yes"}'],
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
  it("allows its own exact persisted decision during sign-time re-evaluation", () => {
    const i = validInput(); i.priorDecisions = [{ pitchId: i.pitch.pitchId, scheduleId: i.body.scheduleId, status: "inflight" }];
    expect(decide(i, yes).policy.violations.map((v) => v.code)).not.toContain("REPLAY");
  });
  it("keeps a final own decision as replay at sign time", () => {
    const i = validInput(); i.priorDecisions = [{ pitchId: i.pitch.pitchId, scheduleId: i.body.scheduleId, status: "final" }];
    expect(decide(i, yes).policy.violations.map((v) => v.code)).toContain("REPLAY");
  });
  it("keeps duplicate own inflight decisions as replay at sign time", () => {
    const i = validInput(); i.priorDecisions = [
      { pitchId: i.pitch.pitchId, scheduleId: i.body.scheduleId, status: "inflight" },
      { pitchId: i.pitch.pitchId, scheduleId: i.body.scheduleId, status: "inflight" },
    ];
    expect(decide(i, yes).policy.violations.map((v) => v.code)).toContain("REPLAY");
  });
  it("keeps an inflight and final own copy as replay at sign time", () => {
    const i = validInput(); i.priorDecisions = [
      { pitchId: i.pitch.pitchId, scheduleId: i.body.scheduleId, status: "inflight" },
      { pitchId: i.pitch.pitchId, scheduleId: i.body.scheduleId, status: "final" },
    ];
    expect(decide(i, yes).policy.violations.map((v) => v.code)).toContain("REPLAY");
  });
  it("keeps replay protection for a matching pitch with another schedule", () => {
    const i = validInput(); i.priorDecisions = [{ pitchId: i.pitch.pitchId, scheduleId: "other", status: "final" }];
    expect(decide(i, yes).policy.violations.map((v) => v.code)).toContain("REPLAY");
  });
  it("keeps replay protection for a matching schedule with another pitch", () => {
    const i = validInput(); i.priorDecisions = [{ pitchId: "other", scheduleId: i.body.scheduleId, status: "final" }];
    expect(decide(i, yes).policy.violations.map((v) => v.code)).toContain("REPLAY");
  });
  it("re-runs policy at sign time and rejects a newly stale quote", () => {
    const i = validInput(); i.nowMs = 1_060_001;
    expect(decide(i, yes).vote).toBe("no");
    expect(decide(i, yes).policy.violations.map((v) => v.code)).toContain("QUOTE_STALE");
  });
  it("fails closed without throwing on an invalid sign-time clock", () => {
    const i = validInput(); i.nowMs = Number.NaN;
    expect(decide(i, yes).policy.violations.map((v) => v.code)).toEqual(["CLOCK"]);
  });
  it("rejects a key smuggled through a unicode escape (\\u0076ote)", () => {
    const parsed = parseLlmVerdict('{"vote":"no","confidence":0.1,"reasons":["x"],"\\u0076ote":"yes"}');
    expect(parsed.vote).toBe("no");
    expect(parsed.parseError).toBeDefined();
  });
  it("rejects reasons over 554 serialized bytes even when under 200 characters each (Cyrillic)", () => {
    const long = "ж".repeat(110); // 110 chars, 220 bytes; serialized array 670 bytes
    const parsed = parseLlmVerdict(JSON.stringify({ vote: "yes", confidence: 0.5, reasons: [long, long, long] }));
    expect(parsed.vote).toBe("no");
    expect(parsed.parseError).toBe("reasons exceed 554 serialized UTF-8 bytes");
  });
  it("rejects reasons that only grow past the limit through JSON escaping (quotes)", () => {
    const quotes = '"'.repeat(200); // 200 bytes raw, 400 bytes escaped
    const parsed = parseLlmVerdict(JSON.stringify({ vote: "yes", confidence: 0.5, reasons: [quotes, quotes] }));
    expect(parsed.vote).toBe("no");
  });
  it("accepts reasons exactly at the 554-byte serialized limit", () => {
    const parsed = parseLlmVerdict(JSON.stringify({ vote: "yes", confidence: 0.5, reasons: ["a".repeat(181), "b".repeat(181), "c".repeat(182)] }));
    expect(parsed.vote).toBe("yes");
  });
  it("rejects reasons one serialized byte beyond the limit", () => {
    const parsed = parseLlmVerdict(JSON.stringify({ vote: "yes", confidence: 0.5, reasons: ["a".repeat(181), "b".repeat(181), "c".repeat(183)] }));
    expect(new TextEncoder().encode(JSON.stringify(["a".repeat(181), "b".repeat(181), "c".repeat(183)])).length).toBe(MAX_REASONS_JSON_BYTES + 1);
    expect(parsed.vote).toBe("no");
    expect(parsed.parseError).toBe(`reasons exceed ${MAX_REASONS_JSON_BYTES} serialized UTF-8 bytes`);
  });
});
