import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileCursor } from "./fileCursor.js";
import { FileDecisionStore } from "./fileDecisionStore.js";
import { FileOutstanding } from "./fileOutstanding.js";
import { writeAtomicJson } from "./atomicJson.js";

async function paths(): Promise<{ decisions: string; outstanding: string; cursor: string }> {
  const dir = await mkdtemp(join(tmpdir(), "three-keys-store-"));
  return { decisions: join(dir, "decisions.json"), outstanding: join(dir, "outstanding.json"), cursor: join(dir, "cursor.json") };
}

describe("file stores", () => {
  it("writes through a UUID temp file, fsync, and rename", async () => {
    const calls: string[] = [];
    await writeAtomicJson("/state.json", { ok: true }, {
      pid: 42, randomUUID: () => "first-uuid",
      open: async (path) => {
        calls.push(`open:${path}`);
        return { writeFile: async () => { calls.push("write"); }, sync: async () => { calls.push("sync"); }, close: async () => { calls.push("close"); } };
      },
      rename: async (from, to) => { calls.push(`rename:${from}:${to}`); },
    });
    expect(calls).toEqual(["open:/state.json.42.first-uuid.tmp", "write", "sync", "close", "rename:/state.json.42.first-uuid.tmp:/state.json"]);
  });
  it("serializes concurrent reservations so both durable writes persist", async () => {
    const p = await paths(); const store = new FileOutstanding(p.outstanding);
    await Promise.all([store.reserve("0.0.1", 10n, 100n), store.reserve("0.0.2", 20n, 100n)]);
    await expect(store.ownOutstandingSignedTinybar(1n)).resolves.toBe(30n);
  });
  it("serializes concurrent decision writes so both durable writes persist", async () => {
    const p = await paths(); const store = new FileDecisionStore(p.decisions);
    await Promise.all([store.markInflight("pitch-a", "0.0.1"), store.markInflight("pitch-b", "0.0.2")]);
    await expect(store.list()).resolves.toEqual([
      { pitchId: "pitch-a", scheduleId: "0.0.1", status: "inflight", vote: null, published: false, publishAttempts: 0, abandoned: false },
      { pitchId: "pitch-b", scheduleId: "0.0.2", status: "inflight", vote: null, published: false, publishAttempts: 0, abandoned: false },
    ]);
  });
  it("persists publication state across instances and retries legacy final refusals", async () => {
    const p = await paths(); const first = new FileDecisionStore(p.decisions);
    await first.markFinal("pitch-a", "0.0.1", "no", { bodyHash: "a".repeat(64), reasons: ["POLICY"] });
    await first.markPublishAttempt("pitch-a", "0.0.1");
    expect(await new FileDecisionStore(p.decisions).list()).toEqual([{ pitchId: "pitch-a", scheduleId: "0.0.1", status: "final", vote: "no", published: false, verdict: { bodyHash: "a".repeat(64), reasons: ["POLICY"] }, publishAttempts: 1, abandoned: false }]);
    await new FileDecisionStore(p.decisions).markPublished("pitch-a", "0.0.1");
    expect(await new FileDecisionStore(p.decisions).list()).toEqual([{ pitchId: "pitch-a", scheduleId: "0.0.1", status: "final", vote: "no", published: true, verdict: { bodyHash: "a".repeat(64), reasons: ["POLICY"] }, publishAttempts: 1, abandoned: false }]);
    await writeFile(p.decisions, JSON.stringify([{ pitchId: "legacy-no", scheduleId: "0.0.2", status: "final", vote: "no" }]));
    expect(await new FileDecisionStore(p.decisions).list()).toEqual([{ pitchId: "legacy-no", scheduleId: "0.0.2", status: "final", vote: "no", published: false, publishAttempts: 0, abandoned: false }]);
  });
  it("treats only ENOENT as an empty first-run store and propagates malformed reads", async () => {
    const p = await paths();
    await expect(new FileDecisionStore(p.decisions).list()).resolves.toEqual([]);
    await expect(new FileOutstanding(p.outstanding).ownOutstandingSignedTinybar(1n)).resolves.toBe(0n);
    await expect(new FileCursor(p.cursor).get()).resolves.toBe(0);
    await writeFile(p.decisions, "not json"); await writeFile(p.outstanding, "not json"); await writeFile(p.cursor, "not json");
    await expect(new FileDecisionStore(p.decisions).list()).rejects.toThrow();
    await expect(new FileOutstanding(p.outstanding).ownOutstandingSignedTinybar(1n)).rejects.toThrow();
    await expect(new FileCursor(p.cursor).get()).rejects.toThrow();
  });
});
