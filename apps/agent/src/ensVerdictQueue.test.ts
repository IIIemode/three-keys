import { describe, expect, it, vi } from "vitest";
import { EnsVerdictTopic } from "./ensVerdictQueue.js";

const verdict = (pitchId: string) => ({ v: 1 as const, agent: "claude", pitchId, scheduleId: "0.0.1", bodyHash: "a".repeat(64), vote: "yes" as const, reasons: [], atMs: 1 });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ENS verdict queue", () => {
  it("returns after HCS publication while the ENS write hangs", async () => {
    const topic = new EnsVerdictTopic({ publish: async () => {} }, { write: async () => await new Promise<void>(() => {}) }, 150, () => {}, () => new Date(), 1);
    await expect(topic.publish(verdict("pitch-0001"))).resolves.toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 2));
  });
  it("drops a failed ENS write without rejecting the HCS verdict", async () => {
    const logs: string[] = []; const topic = new EnsVerdictTopic({ publish: async () => {} }, { write: async () => { throw new Error("reverted"); } }, 150, (line) => logs.push(line));
    await expect(topic.publish(verdict("pitch-0001"))).resolves.toBeUndefined(); await tick();
    expect(logs.join(" ")).toContain("failed");
  });
  it("clears the timeout after a settled write", async () => {
    vi.useFakeTimers();
    try {
      const topic = new EnsVerdictTopic({ publish: async () => {} }, { write: async () => {} });
      await topic.publish(verdict("pitch-0001")); await Promise.resolve(); await Promise.resolve();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it("keeps only the latest pending payload", async () => {
    let release: (() => void) | undefined; const values: string[] = [];
    const topic = new EnsVerdictTopic({ publish: async () => {} }, { write: async (value) => { values.push(value); if (values.length === 1) await new Promise<void>((resolve) => { release = resolve; }); } });
    await topic.publish(verdict("pitch-0001")); await topic.publish(verdict("pitch-0002")); await topic.publish(verdict("pitch-0003")); release!(); await tick(); await tick();
    expect(values).toHaveLength(2); expect(values[1]).toContain("pitch-0003");
  });
  it("does not offer to ENS when HCS publication fails", async () => {
    let writes = 0; const topic = new EnsVerdictTopic({ publish: async () => { throw new Error("HCS failed"); } }, { write: async () => { writes += 1; } });
    await expect(topic.publish(verdict("pitch-0001"))).rejects.toThrow("HCS failed"); await tick(); expect(writes).toBe(0);
  });
  it("releases a timed-out write so the next offer is written", async () => {
    vi.useFakeTimers();
    try {
      const values: string[] = []; let first = true;
      const topic = new EnsVerdictTopic({ publish: async () => {} }, { write: async (value) => { values.push(value); if (first) { first = false; await new Promise<void>(() => {}); } } });
      await topic.publish(verdict("pitch-0001")); await topic.publish(verdict("pitch-0002"));
      await vi.advanceTimersByTimeAsync(240_000);
      expect(values).toHaveLength(2); expect(values[1]).toContain("pitch-0002");
    } finally { vi.useRealTimers(); }
  });
  it("contains a delayed rejected write without an unhandled rejection", async () => {
    const unhandled: unknown[] = []; const listener = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", listener);
    try {
      const topic = new EnsVerdictTopic({ publish: async () => {} }, { write: async () => await new Promise<void>((_resolve, reject) => setTimeout(() => reject(new Error("reverted")), 0)) });
      await topic.publish(verdict("pitch-0001")); await tick(); await tick();
      expect(unhandled).toEqual([]);
    } finally { process.off("unhandledRejection", listener); }
  });
  it("keeps HCS publication working when ENS is disabled", async () => {
    let published = 0;
    const topic = new EnsVerdictTopic({ publish: async () => { published += 1; } }, null);
    await topic.publish(verdict("pitch-0001"));
    expect(published).toBe(1);
  });
  it("stops ENS writes at the configured daily cap", async () => {
    const values: string[] = []; const topic = new EnsVerdictTopic({ publish: async () => {} }, { write: async (value) => { values.push(value); } }, 1);
    await topic.publish(verdict("pitch-0001")); await tick();
    await topic.publish(verdict("pitch-0002")); await tick();
    expect(values).toHaveLength(1); expect(values[0]).toContain("pitch-0001");
  });
});
