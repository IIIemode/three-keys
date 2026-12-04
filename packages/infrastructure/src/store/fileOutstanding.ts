import { readFile } from "node:fs/promises";
import { reservationHeld } from "@three-keys/domain";
import type { OutstandingPort } from "@three-keys/application";
import { writeAtomicJson } from "./atomicJson.js";
import { AsyncMutex } from "./asyncMutex.js";

type Reservation = { scheduleId: string; payableTinybar: string; expirationSec: string };
function parse(value: unknown): Reservation[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "object" || entry === null || typeof entry.scheduleId !== "string" || !/^[1-9][0-9]*$/.test(String(entry.payableTinybar)) || !/^[0-9]+$/.test(String(entry.expirationSec)))) throw new Error("invalid outstanding store");
  return value as Reservation[];
}

/** Reservations persist through failed signs and disappear only after expiry plus mirror lag. */
export class FileOutstanding implements OutstandingPort {
  private readonly mutex = new AsyncMutex();
  constructor(private readonly path: string) {}
  private async read(): Promise<Reservation[]> {
    try { return parse(JSON.parse(await readFile(this.path, "utf8"))); }
    catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }
  async reserve(scheduleId: string, payableTinybar: bigint, expirationSec: bigint): Promise<void> {
    await this.mutex.run(async () => {
      const records = await this.read();
      if (records.some((record) => record.scheduleId === scheduleId)) throw new Error("outstanding reservation already exists");
      records.push({ scheduleId, payableTinybar: payableTinybar.toString(), expirationSec: expirationSec.toString() });
      await writeAtomicJson(this.path, records);
    });
  }
  async ownOutstandingSignedTinybar(nowSec: bigint): Promise<bigint> {
    return this.mutex.run(async () => {
      const current = await this.read();
      const kept = current.filter((entry) => reservationHeld(BigInt(entry.expirationSec), nowSec));
      if (kept.length !== current.length) await writeAtomicJson(this.path, kept);
      return kept.reduce((sum, entry) => sum + BigInt(entry.payableTinybar), 0n);
    });
  }
}
