import { ipLimitKey, parsePitch } from "@three-keys/domain";
import { ServiceError } from "./errors.js";
import type { RelayDecoderPort, RelayLedgerPort, VisitorStorePort } from "./ports.js";
import type { SlidingWindowLimiter } from "./rateLimiter.js";

const MAX_PARALLEL = 2;

/**
 * Forwards a visitor-signed HCS message. It never signs or alters the bytes: the checks below only decide
 * whether this server is willing to pay the network to carry them.
 */
export class Relay {
  private inflight = 0;
  constructor(private readonly deps: {
    decoder: RelayDecoderPort; ledger: RelayLedgerPort; visitors: Pick<VisitorStorePort, "hasAccount">; perIp: SlidingWindowLimiter;
    requestsTopic: () => string; pitchMinTinybar: bigint; pitchMaxTinybar: bigint; nowMs: () => number;
  }) {}

  async submit(bytes: Uint8Array, ip: string | null): Promise<{ transactionId: string; sequence: number }> {
    // 1. Decoding rejects non-HCS transactions and node lists whose bodies differ beyond nodeAccountID.
    const decoded = this.deps.decoder.decode(bytes);
    // 2. Only the public requests topic.
    if (decoded.topicId !== this.deps.requestsTopic()) throw new ServiceError("wrong topic", 400);
    // 3. One whole message, no chunks, within one HCS transaction.
    if (decoded.chunked || decoded.message.byteLength > 1024) throw new ServiceError("message must be a single chunk of at most 1024 bytes", 400);
    // 4. The payload is a closed, valid pitch.
    let raw: unknown;
    try { raw = JSON.parse(new TextDecoder().decode(decoded.message)); } catch { throw new ServiceError("pitch is not JSON", 400); }
    const pitch = parsePitch(raw);
    // The parser's reasons are fixed texts; the visitor's input is never echoed back.
    if ("error" in pitch) throw new ServiceError(`pitch is invalid: ${pitch.error}`, 400);
    // 5. The amount is within the room's range.
    if (pitch.action.amountTinybar < this.deps.pitchMinTinybar || pitch.action.amountTinybar > this.deps.pitchMaxTinybar) throw new ServiceError("pitch amount is out of range", 400);
    // 6. The payer is an account our sponsor created: strangers cannot spend the relay.
    if (!(await this.deps.visitors.hasAccount(decoded.payer))) throw new ServiceError("payer was not sponsored", 403);
    // 7. Per-client hourly limit, then at most two sends at once.
    const key = ipLimitKey(ip) ?? ip ?? "unknown"; const now = this.deps.nowMs();
    if (!this.deps.perIp.has(key, now)) throw new ServiceError("relay limit", 429);
    if (this.inflight >= MAX_PARALLEL) throw new ServiceError("relay busy", 429);
    this.deps.perIp.record(key, now); this.inflight += 1;
    try { return await this.deps.ledger.submit(bytes); } finally { this.inflight -= 1; }
  }
}
