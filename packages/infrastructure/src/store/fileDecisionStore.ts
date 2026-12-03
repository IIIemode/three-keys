import { readFile } from "node:fs/promises";
import type { DecisionStorePort, PriorDecision, StoredVerdict } from "@three-keys/application";
import { writeAtomicJson } from "./atomicJson.js";
import { AsyncMutex } from "./asyncMutex.js";

type Stored = Omit<PriorDecision, "vote" | "published" | "publishAttempts" | "abandoned"> & {
  vote?: "yes" | "no" | null;
  published?: boolean;
  publishAttempts?: number;
  abandoned?: boolean;
};

function validVerdict(value: unknown): value is StoredVerdict {
  return typeof value === "object" && value !== null && typeof (value as StoredVerdict).bodyHash === "string" && Array.isArray((value as StoredVerdict).reasons) && (value as StoredVerdict).reasons.every((reason) => typeof reason === "string");
}

function parse(value: unknown): PriorDecision[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "object" || entry === null || typeof entry.pitchId !== "string" || typeof entry.scheduleId !== "string" || (entry.status !== "inflight" && entry.status !== "final") || (entry.vote !== undefined && entry.vote !== null && entry.vote !== "yes" && entry.vote !== "no") || (entry.published !== undefined && typeof entry.published !== "boolean") || (entry.verdict !== undefined && !validVerdict(entry.verdict)) || (entry.publishAttempts !== undefined && (!Number.isInteger(entry.publishAttempts) || entry.publishAttempts < 0)) || (entry.abandoned !== undefined && typeof entry.abandoned !== "boolean"))) throw new Error("invalid decision store");
  return (value as Stored[]).map((entry) => ({
    ...entry,
    vote: entry.vote ?? null,
    // Legacy final no records predate the outbox; retry them. Other legacy records stay replays.
    published: entry.published ?? !(entry.status === "final" && entry.vote === "no"),
    publishAttempts: entry.publishAttempts ?? 0,
    abandoned: entry.abandoned ?? false,
  }));
}

/** Durable replay ledger. It intentionally retains every final decision forever. */
export class FileDecisionStore implements DecisionStorePort {
  private readonly mutex = new AsyncMutex();
  constructor(private readonly path: string) {}
  private async read(): Promise<PriorDecision[]> {
    try { return parse(JSON.parse(await readFile(this.path, "utf8"))); }
    catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }
  async list(): Promise<PriorDecision[]> { return this.mutex.run(() => this.read()); }
  async markInflight(pitchId: string, scheduleId: string): Promise<void> {
    await this.mutex.run(async () => {
      const records = await this.read();
      if (records.some((record) => record.pitchId === pitchId || record.scheduleId === scheduleId)) throw new Error("decision already exists");
      records.push({ pitchId, scheduleId, status: "inflight", vote: null, published: false, publishAttempts: 0, abandoned: false });
      await writeAtomicJson(this.path, records);
    });
  }
  async markFinal(pitchId: string, scheduleId: string, vote: "yes" | "no", verdict?: StoredVerdict): Promise<void> {
    await this.mutex.run(async () => {
      const records = await this.read();
      if (records.some((record) => record.pitchId === pitchId && record.scheduleId === scheduleId && record.status === "final")) throw new Error("final decision already exists");
      const inflight = records.findIndex((record) => record.pitchId === pitchId && record.scheduleId === scheduleId && record.status === "inflight");
      const final = { pitchId, scheduleId, status: "final" as const, vote, published: false, ...(verdict === undefined ? {} : { verdict: { bodyHash: verdict.bodyHash, reasons: [...verdict.reasons] } }), publishAttempts: 0, abandoned: false };
      if (inflight >= 0) records[inflight] = final;
      else records.push(final);
      await writeAtomicJson(this.path, records);
    });
  }
  async markPublishAttempt(pitchId: string, scheduleId: string): Promise<void> {
    await this.mutex.run(async () => {
      const records = await this.read();
      const index = records.findIndex((record) => record.pitchId === pitchId && record.scheduleId === scheduleId && record.status === "final");
      if (index < 0) throw new Error("final decision does not exist");
      records[index] = { ...records[index]!, publishAttempts: (records[index]!.publishAttempts ?? 0) + 1 };
      await writeAtomicJson(this.path, records);
    });
  }
  async markPublished(pitchId: string, scheduleId: string): Promise<void> {
    await this.mutex.run(async () => {
      const records = await this.read();
      const index = records.findIndex((record) => record.pitchId === pitchId && record.scheduleId === scheduleId && record.status === "final");
      if (index < 0) throw new Error("final decision does not exist");
      records[index] = { ...records[index]!, published: true };
      await writeAtomicJson(this.path, records);
    });
  }
  async markAbandoned(pitchId: string, scheduleId: string): Promise<void> {
    await this.mutex.run(async () => {
      const records = await this.read();
      const index = records.findIndex((record) => record.pitchId === pitchId && record.scheduleId === scheduleId && record.status === "final");
      if (index < 0) throw new Error("final decision does not exist");
      records[index] = { ...records[index]!, abandoned: true };
      await writeAtomicJson(this.path, records);
    });
  }
}
