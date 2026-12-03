import { readFile } from "node:fs/promises";
import type { CursorStorePort } from "@three-keys/application";
import { writeAtomicJson } from "./atomicJson.js";
import { AsyncMutex } from "./asyncMutex.js";

export class FileCursor implements CursorStorePort {
  private readonly mutex = new AsyncMutex();
  constructor(private readonly path: string) {}
  async get(): Promise<number> {
    return this.mutex.run(async () => {
      try {
        const value: unknown = JSON.parse(await readFile(this.path, "utf8"));
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("invalid cursor store");
        return value;
      } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0; throw error; }
    });
  }
  async set(sequenceNumber: number): Promise<void> {
    if (!Number.isSafeInteger(sequenceNumber) || sequenceNumber < 0) throw new Error("invalid cursor");
    await this.mutex.run(() => writeAtomicJson(this.path, sequenceNumber));
  }
}
