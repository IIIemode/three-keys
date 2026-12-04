/** In-memory sliding window per key. Memory is bounded: expired keys go first, then the oldest key. */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly limit: number, private readonly windowMs: number, private readonly maxKeys = 10_000) {}

  private fresh(key: string, nowMs: number): number[] {
    const values = (this.hits.get(key) ?? []).filter((at) => at > nowMs - this.windowMs);
    if (values.length === 0) this.hits.delete(key); else this.hits.set(key, values);
    return values;
  }

  has(key: string, nowMs: number): boolean { return this.fresh(key, nowMs).length < this.limit; }

  record(key: string, nowMs: number): void {
    const values = this.fresh(key, nowMs); values.push(nowMs); this.hits.set(key, values);
    if (this.hits.size <= this.maxKeys) return;
    for (const other of [...this.hits.keys()]) { if (this.fresh(other, nowMs).length === 0 && this.hits.size <= this.maxKeys) break; }
    while (this.hits.size > this.maxKeys) this.hits.delete(this.hits.keys().next().value!);
  }

  /** True and recorded when the key still has room. */
  take(key: string, nowMs: number): boolean {
    if (!this.has(key, nowMs)) return false;
    this.record(key, nowMs);
    return true;
  }
}
