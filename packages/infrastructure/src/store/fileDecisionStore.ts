import { readFile } from "node:fs/promises";
import type { DecisionStorePort, PriorDecision } from "@three-keys/application";
import { writeAtomicJson } from "./atomicJson.js";
import { AsyncMutex } from "./asyncMutex.js";

type Stored = PriorDecision & { vote?: "yes" | "no" };

function parse(value: unknown): Stored[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "object" || entry === null || typeof entry.pitchId !== "string" || typeof entry.scheduleId !== "string" || (entry.status !== "inflight" && entry.status !== "final") || (entry.vote !== undefined && entry.vote !== "yes" && entry.vote !== "no"))) throw new Error("invalid decision store");
  return value as Stored[];
}

/** Durable replay ledger. It intentionally retains every final decision forever. */
export class FileDecisionStore implements DecisionStorePort {
  private readonly mutex = new AsyncMutex();
  constructor(private readonly path: string) {}
  private async read(): Promise<Stored[]> {
    try { return parse(JSON.parse(await readFile(this.path, "utf8"))); }
    catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }
  async list(): Promise<PriorDecision[]> { return this.mutex.run(() => this.read()); }
  async markInflight(pitchId: string, scheduleId: string): Promise<void> {
    await this.mutex.run(async () => {
      const records = await this.read();
      if (records.some((record) => record.pitchId === pitchId || record.scheduleId === scheduleId)) throw new Error("decision already exists");
      records.push({ pitchId, scheduleId, status: "inflight" });
      await writeAtomicJson(this.path, records);
    });
  }
  async markFinal(pitchId: string, scheduleId: string, vote: "yes" | "no"): Promise<void> {
    await this.mutex.run(async () => {
      const records = await this.read();
      if (records.some((record) => record.pitchId === pitchId && record.scheduleId === scheduleId && record.status === "final")) throw new Error("final decision already exists");
      const inflight = records.findIndex((record) => record.pitchId === pitchId && record.scheduleId === scheduleId && record.status === "inflight");
      if (inflight >= 0) records[inflight] = { pitchId, scheduleId, status: "final", vote };
      else records.push({ pitchId, scheduleId, status: "final", vote });
      await writeAtomicJson(this.path, records);
    });
  }
}
