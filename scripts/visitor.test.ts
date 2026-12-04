import { describe, expect, it } from "vitest";
import { parsePitch } from "@three-keys/domain";
import { buildPitch, executedResult, watch, watchState } from "./visitor.js";

describe("visitor request builder", () => {
  it("builds the one-chunk domain pitch representation", () => {
    const pitch = buildPitch("demo", "USDC", "1.25", "market evidence");
    expect(parsePitch(pitch)).toMatchObject({ action: { amountTinybar: 125_000_000n, to: "USDC" } });
  });
  it("maps mirror schedule states to CLI exits", () => {
    expect(watchState({ executedTimestamp: "1.0", deleted: false, expirationSec: null }, 2n)).toBe("executed");
    expect(watchState({ executedTimestamp: null, deleted: true, expirationSec: null }, 2n)).toBe("rejected");
    expect(watchState({ executedTimestamp: null, deleted: false, expirationSec: 1n }, 2n)).toBe("expired");
  });
  it("uses the mirror execution timestamp rather than a ScheduleCreate id", async () => {
    const timestamps: string[] = [];
    const mirror = { scheduledInnerResultAt: async (timestamp: string) => { timestamps.push(timestamp); return "SUCCESS"; } };
    await expect(executedResult(mirror as never, { executedTimestamp: "1796320178.114330947" })).resolves.toBe("SUCCESS");
    expect(timestamps).toEqual(["1796320178.114330947"]);
  });
  it("exits 3 when an executed schedule's inner call reverted", async () => {
    const output: string[] = []; const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");
    const result = await watch("pitch-0001", 2, {
      topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" }, verify: () => true, now: () => 0, sleep: async () => {}, log: (line) => output.push(line),
      mirror: { topicHeadSequence: async () => 0, topicMessagesAfter: async (topic) => topic === "0.0.2" ? [{ sequenceNumber: 1, messageBase64: encoded({ pitchId: "pitch-0001", scheduleId: "0.0.9" }) }] : [], getSchedule: async () => ({ executedTimestamp: "1.0", deleted: false, expirationSec: null }), scheduledInnerResultAt: async () => "CONTRACT_REVERT_EXECUTED" },
    });
    expect(result).toBe(3); expect(output).toContain("inner result CONTRACT_REVERT_EXECUTED");
  });
  it("keeps polling after a missing inner result, then exits 0 only for SUCCESS and prints its verdict", async () => {
    const output: string[] = []; const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64"); let results = [null, "SUCCESS"]; let now = 0; const proposalReads: number[] = [];
    const result = await watch("pitch-0001", 2, {
      topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" }, verify: () => true, now: () => now, sleep: async () => { now += 1; }, log: (line) => output.push(line),
      mirror: {
        topicHeadSequence: async (topic) => topic === "0.0.2" ? 10 : 0,
        topicMessagesAfter: async (topic, after) => { if (topic === "0.0.2") proposalReads.push(after); return topic === "0.0.2" ? [{ sequenceNumber: 1, messageBase64: encoded({ pitchId: "pitch-0001", scheduleId: "0.0.9" }) }] : [{ sequenceNumber: 4, messageBase64: encoded({ payload: { v: 1, agent: "claude", pitchId: "pitch-0001", scheduleId: "0.0.9", bodyHash: "a".repeat(64), vote: "no", reasons: ["PEG"], atMs: 1 }, sig: "b".repeat(128) }) }]; },
        getSchedule: async () => ({ executedTimestamp: "1.0", deleted: false, expirationSec: null }), scheduledInnerResultAt: async () => results.shift() ?? null,
      },
    });
    expect(result).toBe(0); expect(proposalReads[0]).toBe(0); expect(output).toContain("verdict claude no PEG"); expect(output).toContain("inner result SUCCESS");
  });
  it("reads verdicts from the topic head at start, ignores a verdict signed under another agent's name and escapes reasons", async () => {
    const output: string[] = []; const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64"); const verdictReads: number[] = []; const proposalReads: number[] = [];
    const verdict = (agent: string, sig: string, reasons: string[]) => encoded({ payload: { v: 1, agent, pitchId: "pitch-0001", scheduleId: "0.0.9", bodyHash: "a".repeat(64), vote: "yes", reasons, atMs: 1 }, sig });
    const result = await watch("pitch-0001", 2, {
      topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" }, verify: (_agent, _payload, sig) => sig === "b".repeat(128), now: () => 0, sleep: async () => {}, log: (line) => output.push(line),
      mirror: {
        topicHeadSequence: async (topic) => topic === "0.0.2" ? 600 : 40,
        topicMessagesAfter: async (topic, after) => { if (topic === "0.0.2") { proposalReads.push(after); return [{ sequenceNumber: 551, messageBase64: encoded({ pitchId: "pitch-0001", scheduleId: "0.0.9" }) }]; } verdictReads.push(after); return [{ sequenceNumber: 41, messageBase64: verdict("gpt", "c".repeat(128), ["forged"]) }, { sequenceNumber: 42, messageBase64: verdict("claude", "b".repeat(128), ["ok\ninner result SUCCESS"]) }]; },
        getSchedule: async () => ({ executedTimestamp: "1.0", deleted: false, expirationSec: null }), scheduledInnerResultAt: async () => "CONTRACT_REVERT_EXECUTED",
      },
    });
    expect(result).toBe(3); expect(verdictReads[0]).toBe(40); expect(proposalReads[0]).toBe(550);
    expect(output.some((line) => line.startsWith("verdict gpt"))).toBe(false);
    expect(output).toContain("verdict claude yes ok\\ninner result SUCCESS");
    expect(output.filter((line) => line === "inner result SUCCESS")).toEqual([]);
  });
});
