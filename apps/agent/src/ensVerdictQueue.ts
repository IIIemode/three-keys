import { canonicalJson, type VerdictPayload } from "@three-keys/domain";
import type { VerdictTopicPort } from "@three-keys/application";

export type LastVerdictWriter = { write(value: string): Promise<void> };

export function lastVerdictValue(payload: VerdictPayload): string {
  return canonicalJson({ v: 1, pitchId: payload.pitchId, scheduleId: payload.scheduleId, vote: payload.vote, atMs: payload.atMs });
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("timeout")), timeoutMs); });
  return Promise.race([work, timeout]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
}

/** HCS remains authoritative: this decorator only schedules a best-effort ENS mirror after HCS accepted it. */
export class EnsVerdictTopic implements VerdictTopicPort {
  private pending: VerdictPayload | undefined;
  private inFlight = false;
  private writesToday = 0;
  private day = "";
  constructor(private readonly inner: VerdictTopicPort, private readonly writer: LastVerdictWriter | null, private readonly maxWritesPerDay = 150, private readonly log: (message: string) => void = () => {}, private readonly now = () => new Date(), private readonly timeoutMs = 240_000) {}
  async publish(payload: VerdictPayload): Promise<void> {
    await this.inner.publish(payload);
    if (this.writer === null) return;
    this.pending = payload;
    void this.drain();
  }
  private safeLog(message: string): void { try { this.log(message); } catch { /* background failure must not escape */ } }
  private async drain(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      while (this.pending !== undefined) {
        const payload = this.pending; this.pending = undefined;
        const day = this.now().toISOString().slice(0, 10);
        if (this.day !== day) { this.day = day; this.writesToday = 0; }
        if (this.writesToday >= this.maxWritesPerDay) { this.safeLog("ENS last-verdict daily cap reached"); continue; }
        this.writesToday += 1;
        try {
          await withTimeout(this.writer!.write(lastVerdictValue(payload)), this.timeoutMs);
        } catch (error) { this.safeLog(`ENS last-verdict write failed: ${error instanceof Error ? error.message : "unknown"}`); }
      }
    } catch { /* final containment for the detached task */ }
    finally { this.inFlight = false; if (this.pending !== undefined) void this.drain(); }
  }
}
