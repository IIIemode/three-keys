import type { MirrorPort, MirrorSchedule, TreasuryKey } from "@three-keys/application";

type Fetch = typeof fetch;
type Json = Record<string, any>;

function sec(value: string | null | undefined): bigint | null {
  if (value == null) return null;
  const match = /^(\d+)(?:\.\d+)?$/.exec(value);
  return match === null ? null : BigInt(match[1]!);
}

function url(base: string, next: string): string {
  return next.startsWith("http") ? next : new URL(next, `${base}/`).toString();
}

function mirrorSchedule(value: Json): MirrorSchedule {
  return {
    scheduleId: value.schedule_id,
    payerAccountId: value.payer_account_id,
    creatorAccountId: value.creator_account_id,
    memo: value.memo ?? "",
    expirationSec: sec(value.expiration_time),
    waitForExpiry: value.wait_for_expiry === true,
    executedTimestamp: value.executed_timestamp ?? null,
    deleted: value.deleted === true,
    signaturePublicKeyPrefixes: (value.signatures ?? []).map((signature: Json) => signature.public_key_prefix),
    transactionBodyBase64: value.transaction_body,
  };
}

export class MirrorClient implements MirrorPort {
  private readonly base: string;
  private readonly request: Fetch;

  constructor(baseUrl: string, request: Fetch = fetch) {
    this.base = baseUrl.replace(/\/$/, "");
    this.request = request;
  }

  private async json(path: string): Promise<{ response: Response; body: Json }> {
    const response = await this.request(url(this.base, path));
    const body = await response.json() as Json;
    if (!response.ok) throw new Error(`mirror ${response.status}: ${JSON.stringify(body)}`);
    return { response, body };
  }

  private async pages(path: string, key: string): Promise<Json[]> {
    const values: Json[] = [];
    let next: string | null = path;
    while (next !== null) {
      const { body } = await this.json(next);
      values.push(...(body[key] ?? []));
      next = body.links?.next ?? null;
    }
    return values;
  }

  async getSchedule(scheduleId: string): Promise<MirrorSchedule | null> {
    const response = await this.request(url(this.base, `/api/v1/schedules/${scheduleId}`));
    if (response.status === 404) return null;
    const body = await response.json() as Json;
    if (!response.ok) throw new Error(`mirror ${response.status}: ${JSON.stringify(body)}`);
    return mirrorSchedule(body);
  }

  async listOpenTreasurySchedules(treasuryId: string, proposerAccountId: string, nowSec: bigint): Promise<string[]> {
    // Mirror's account.id filter applies to the creator, not payer. The proposer
    // created these schedules; payer filtering happens locally against treasury.
    const schedules = await this.pages(`/api/v1/schedules?account.id=${encodeURIComponent(proposerAccountId)}&limit=100&order=asc`, "schedules");
    return schedules
      .map(mirrorSchedule)
      .filter((schedule) => schedule.payerAccountId === treasuryId && schedule.executedTimestamp === null && !schedule.deleted && schedule.expirationSec !== null && schedule.expirationSec > nowSec)
      .map((schedule) => schedule.scheduleId);
  }

  async treasuryOutflowLast24hTinybar(treasuryId: string, nowSec: bigint): Promise<bigint> {
    const from = nowSec - 86_400n;
    const transactions = await this.pages(`/api/v1/transactions?account.id=${encodeURIComponent(treasuryId)}&timestamp=gte:${from}&limit=100&order=asc`, "transactions");
    let total = 0n;
    for (const transaction of transactions) {
      if (transaction.result !== "SUCCESS" || sec(transaction.consensus_timestamp) === null || sec(transaction.consensus_timestamp)! < from) continue;
      for (const transfer of transaction.transfers ?? []) {
        if (transfer.account === treasuryId && BigInt(transfer.amount) < 0n) total -= BigInt(transfer.amount);
      }
    }
    return total;
  }

  async accountIdByEvmAddress(evm: string): Promise<string | null> {
    const response = await this.request(url(this.base, `/api/v1/accounts/${evm}`));
    if (response.status === 404) return null;
    const body = await response.json() as Json;
    if (!response.ok) throw new Error(`mirror ${response.status}: ${JSON.stringify(body)}`);
    return body.account ?? null;
  }

  async accountKey(accountId: string): Promise<TreasuryKey | null> {
    const { body } = await this.json(`/api/v1/accounts/${accountId}`);
    const key = body.key;
    if (key == null) return null;
    if (key._type === "KEY_LIST") {
      const keys = (key.keys ?? []).map((entry: Json | string) => typeof entry === "string" ? entry : entry.key).filter((entry: unknown): entry is string => typeof entry === "string");
      if (!Number.isInteger(key.threshold)) return null;
      return { kind: "threshold", threshold: key.threshold, keys };
    }
    if (typeof key.key !== "string") return null;
    return { kind: "single", key: key.key };
  }
}
