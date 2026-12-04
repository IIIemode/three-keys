import { createRequire } from "node:module";
import type { MirrorPort, MirrorSchedule, ScheduleOutcomePort, TopicMessage, TreasuryHoldings, TreasuryHoldingsPort, TreasuryKey } from "@three-keys/application";

type Fetch = typeof fetch;
type Json = Record<string, any>;

const requireFromSdk = createRequire(createRequire(import.meta.url).resolve("@hiero-ledger/sdk"));
const { proto } = requireFromSdk("@hiero-ledger/proto") as { proto: { Key: { decode(bytes: any): any } } };
const { Reader } = requireFromSdk("protobufjs/minimal.js") as { Reader: { create(bytes: Uint8Array): { discardUnknown: boolean } } };

export type MirrorClientOptions = { timeoutMs?: number; pageLimit?: number };

function sec(value: string | null | undefined): bigint | null {
  if (value == null) return null;
  const match = /^(\d+)(?:\.\d+)?$/.exec(value);
  return match === null ? null : BigInt(match[1]!);
}

/** A mirror answer the client cannot use. The message holds only the HTTP status and the public mirror body, so a background loop may log it. */
export class MirrorError extends Error { override name = "MirrorError"; }

/** A proxy error page (HTML 502/503) is not JSON: it becomes a MirrorError with the status, never a bare SyntaxError. */
async function readBody(response: Response): Promise<Json> {
  const text = await response.text();
  try { return JSON.parse(text) as Json; } catch { throw new MirrorError(`mirror ${response.status}: body is not JSON`); }
}

function url(base: string, next: string): string {
  return next.startsWith("http") ? next : new URL(next, `${base}/`).toString();
}

function array(value: unknown, name: string): Json[] {
  if (!Array.isArray(value)) throw new Error(`mirror ${name} is not an array`);
  return value as Json[];
}

function consensusSec(value: unknown): bigint {
  const parsed = typeof value === "string" ? sec(value) : null;
  if (parsed === null) throw new Error("mirror consensus_timestamp is invalid");
  return parsed;
}

function mirrorTransactionId(transactionId: string): string {
  const match = /^(0\.0\.[0-9]+)@([0-9]+)\.([0-9]+)$/.exec(transactionId);
  return match === null ? transactionId : `${match[1]}-${match[2]}-${match[3]!.padStart(9, "0")}`;
}

function topicMessage(value: Json): TopicMessage {
  if (!Number.isSafeInteger(value.sequence_number) || value.sequence_number < 1) throw new Error("mirror topic sequence number is invalid");
  if (typeof value.consensus_timestamp !== "string" || sec(value.consensus_timestamp) === null) throw new Error("mirror topic consensus timestamp is invalid");
  if (typeof value.payer_account_id !== "string" || value.payer_account_id === "") throw new Error("mirror topic payer account is invalid");
  if (typeof value.message !== "string") throw new Error("mirror topic message is invalid");
  const chunk = value.chunk_info;
  const chunkTotal = chunk == null ? 1 : typeof chunk === "object" && Number.isSafeInteger(chunk.total) && chunk.total > 0 ? chunk.total : null;
  if (chunkTotal === null) throw new Error("mirror topic chunk info is invalid");
  return { sequenceNumber: value.sequence_number, consensusTimestamp: value.consensus_timestamp, payerAccountId: value.payer_account_id, messageBase64: value.message, chunkTotal };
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
    // The mirror node encodes each signer key prefix as base64; ports and ENS keys are hex.
    signaturePublicKeyPrefixes: array(value.signatures, "schedule signatures").map((signature) => Buffer.from(String(signature.public_key_prefix ?? ""), "base64").toString("hex")),
    transactionBodyBase64: value.transaction_body,
  };
}

function hasUnknowns(value: any): boolean {
  return Array.isArray(value?.$unknowns) && value.$unknowns.length > 0;
}

function compressedSecp256k1(value: any): string {
  if (value === null || typeof value !== "object" || hasUnknowns(value) || Object.keys(value).some((field) => field !== "ECDSASecp256k1")) {
    throw new Error("mirror account key contains an unsupported key type");
  }
  const bytes = value.ECDSASecp256k1;
  if (!(bytes instanceof Uint8Array) || bytes.length !== 33 || (bytes[0] !== 2 && bytes[0] !== 3)) {
    throw new Error("mirror account key contains an unsupported key type");
  }
  return Buffer.from(bytes).toString("hex");
}

function directCompressedSecp256k1(encoded: unknown): string {
  if (typeof encoded !== "string" || !/^(?:02|03)[0-9a-f]{64}$/i.test(encoded)) throw new Error("mirror topic key contains an unsupported key type");
  return encoded.toLowerCase();
}

function protobufKey(encoded: string): TreasuryKey {
  if (!/^(?:[0-9a-f]{2})+$/i.test(encoded)) throw new Error("mirror account key protobuf is invalid");
  const reader = Reader.create(Buffer.from(encoded, "hex"));
  reader.discardUnknown = false;
  const key = proto.Key.decode(reader);
  if (hasUnknowns(key)) throw new Error("mirror account key contains unknown fields");
  if (key.thresholdKey !== null && key.thresholdKey !== undefined) {
    const thresholdKey = key.thresholdKey;
    if (Object.keys(key).some((field) => field !== "thresholdKey") || hasUnknowns(thresholdKey) || !Number.isInteger(thresholdKey.threshold) || thresholdKey.threshold < 1 || thresholdKey.keys === null || typeof thresholdKey.keys !== "object" || hasUnknowns(thresholdKey.keys) || !Array.isArray(thresholdKey.keys.keys)) {
      throw new Error("mirror account key contains an unsupported key type");
    }
    return { kind: "threshold", threshold: thresholdKey.threshold, keys: thresholdKey.keys.keys.map(compressedSecp256k1) };
  }
  if (Object.keys(key).some((field) => field !== "ECDSASecp256k1")) throw new Error("mirror account key contains an unsupported key type");
  return { kind: "single", key: compressedSecp256k1(key) };
}

export class MirrorClient implements MirrorPort, ScheduleOutcomePort, TreasuryHoldingsPort {
  private readonly base: string;
  private readonly request: Fetch;
  private readonly timeoutMs: number;
  private readonly pageLimit: number;
  private readonly decimals = new Map<string, number>();

  constructor(baseUrl: string, request: Fetch = fetch, options: MirrorClientOptions = {}) {
    this.base = baseUrl.replace(/\/$/, "");
    this.request = request;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.pageLimit = options.pageLimit ?? 20;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1) throw new Error("mirror timeout must be a positive integer");
    if (!Number.isSafeInteger(this.pageLimit) || this.pageLimit < 1) throw new Error("mirror page limit must be a positive integer");
  }

  private async json(path: string): Promise<{ response: Response; body: Json }> {
    const response = await this.request(url(this.base, path), { signal: AbortSignal.timeout(this.timeoutMs) });
    const body = await readBody(response);
    if (!response.ok) throw new MirrorError(`mirror ${response.status}: ${JSON.stringify(body)}`);
    return { response, body };
  }

  private async pages(path: string, key: string, stopAt?: (values: Json[]) => boolean): Promise<Json[]> {
    const values: Json[] = [];
    let next: string | null = path;
    let page = 0;
    while (next !== null) {
      if (++page > this.pageLimit) throw new Error(`mirror pagination exceeded ${this.pageLimit} pages`);
      const { body } = await this.json(next);
      const pageValues = array(body[key], key);
      values.push(...pageValues);
      if (stopAt?.(pageValues)) break;
      next = body.links?.next ?? null;
    }
    return values;
  }

  async getSchedule(scheduleId: string): Promise<MirrorSchedule | null> {
    if (!/^0\.0\.[0-9]{1,19}$/.test(scheduleId)) return null;
    const response = await this.request(url(this.base, `/api/v1/schedules/${encodeURIComponent(scheduleId)}`), { signal: AbortSignal.timeout(this.timeoutMs) });
    if (response.status === 404) return null;
    const body = await readBody(response);
    if (!response.ok) throw new MirrorError(`mirror ${response.status}: ${JSON.stringify(body)}`);
    return mirrorSchedule(body);
  }

  async listOpenTreasurySchedules(treasuryId: string, proposerAccountId: string, nowSec: bigint): Promise<string[]> {
    // Mirror's account.id filter applies to the creator, not payer. The proposer
    // created these schedules; payer filtering happens locally against treasury.
    const cutoff = nowSec - 3_600n;
    const schedules = await this.pages(
      `/api/v1/schedules?account.id=${encodeURIComponent(proposerAccountId)}&limit=100&order=desc`,
      "schedules",
      (page) => {
        let reachedCutoff = false;
        for (const schedule of page) {
          if (consensusSec(schedule.consensus_timestamp) < cutoff) reachedCutoff = true;
        }
        return reachedCutoff;
      },
    );
    return schedules
      .map(mirrorSchedule)
      .filter((schedule) => schedule.payerAccountId === treasuryId && schedule.executedTimestamp === null && !schedule.deleted && schedule.expirationSec !== null && schedule.expirationSec > nowSec)
      .map((schedule) => schedule.scheduleId);
  }

  async treasuryOutflowLast24hTinybar(treasuryId: string, nowSec: bigint): Promise<bigint> {
    return (await this.treasuryDebitsLast24h(treasuryId, nowSec)).reduce((total, debit) => total + debit.tinybar, 0n);
  }

  /** Every successful treasury debit of the last 24 h with its consensus second; the policy's daily cap is their sum. */
  async treasuryDebitsLast24h(treasuryId: string, nowSec: bigint): Promise<{ atSec: number; tinybar: bigint }[]> {
    const from = nowSec - 86_400n;
    const transactions = await this.pages(`/api/v1/transactions?account.id=${encodeURIComponent(treasuryId)}&timestamp=gte:${from}&type=debit&result=success&limit=100&order=asc`, "transactions");
    const debits: { atSec: number; tinybar: bigint }[] = [];
    for (const transaction of transactions) {
      const timestamp = consensusSec(transaction.consensus_timestamp);
      if (transaction.result !== "SUCCESS" || timestamp < from) continue;
      let tinybar = 0n;
      for (const transfer of array(transaction.transfers, "transaction transfers")) {
        if (transfer.account === treasuryId && BigInt(transfer.amount) < 0n) tinybar -= BigInt(transfer.amount);
      }
      if (tinybar > 0n) debits.push({ atSec: Number(timestamp), tinybar });
    }
    return debits;
  }

  async accountBalanceTinybar(accountId: string): Promise<bigint> {
    const { body } = await this.json(`/api/v1/balances?account.id=${encodeURIComponent(accountId)}`);
    const balance = array(body.balances, "balances").find((entry) => entry.account === accountId);
    if (balance === undefined || (typeof balance.balance !== "number" && typeof balance.balance !== "string")) throw new Error("mirror account balance is missing");
    try {
      return BigInt(balance.balance);
    } catch {
      throw new Error("mirror account balance is invalid");
    }
  }

  /** HBAR and the named token balances of one account from a single account read; token decimals are cached. */
  async holdings(accountId: string, tokens: Array<{ symbol: string; tokenId: string }>): Promise<TreasuryHoldings> {
    const { body } = await this.json(`/api/v1/accounts/${encodeURIComponent(accountId)}?transactions=false`);
    const balance = body.balance;
    if (balance === null || typeof balance !== "object" || !Array.isArray(balance.tokens)) throw new Error("mirror account balance is invalid");
    const held = new Map<string, bigint>((balance.tokens as Json[]).map((entry) => [String(entry.token_id), BigInt(entry.balance)]));
    return {
      hbarTinybar: BigInt(balance.balance),
      tokens: await Promise.all(tokens.map(async ({ symbol, tokenId }) => ({ symbol, balance: held.get(tokenId) ?? 0n, decimals: await this.tokenDecimals(tokenId) }))),
    };
  }

  private async tokenDecimals(tokenId: string): Promise<number> {
    const known = this.decimals.get(tokenId); if (known !== undefined) return known;
    const { body } = await this.json(`/api/v1/tokens/${encodeURIComponent(tokenId)}`);
    const decimals = Number(body.decimals);
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error("mirror token decimals are invalid");
    this.decimals.set(tokenId, decimals); return decimals;
  }

  async treasuryBalanceTinybar(treasuryId: string): Promise<bigint> { return this.accountBalanceTinybar(treasuryId); }

  async accountKey(accountId: string): Promise<TreasuryKey | null> {
    const { body } = await this.json(`/api/v1/accounts/${accountId}`);
    const key = body.key;
    if (key == null) return null;
    if (key._type !== "ProtobufEncoded" || typeof key.key !== "string") throw new Error("mirror account key is not ProtobufEncoded");
    return protobufKey(key.key);
  }

  async topicSubmitKey(topicId: string): Promise<string | null> {
    const { body } = await this.json(`/api/v1/topics/${encodeURIComponent(topicId)}`);
    const key = body.submit_key;
    if (key == null) return null;
    if (typeof key !== "object") throw new Error("mirror topic key is invalid");
    const record = key as Json;
    if (record._type === "ProtobufEncoded" && typeof record.key === "string") {
      const parsed = protobufKey(record.key);
      if (parsed.kind !== "single") throw new Error("mirror topic key contains an unsupported key type");
      return parsed.key;
    }
    if (record._type === "ECDSA_SECP256K1") return directCompressedSecp256k1(record.key);
    throw new Error("mirror topic key is not a supported ECDSA key");
  }

  async topicMessagesAfter(topicId: string, afterSeq: number): Promise<TopicMessage[]> {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new Error("mirror topic cursor is invalid");
    const messages = await this.pages(`/api/v1/topics/${encodeURIComponent(topicId)}/messages?sequencenumber=gte:${afterSeq + 1}&order=asc&limit=25`, "messages");
    let previous = afterSeq;
    return messages.map((message) => {
      const parsed = topicMessage(message);
      if (parsed.sequenceNumber <= previous) throw new Error("mirror topic sequence numbers are invalid");
      previous = parsed.sequenceNumber;
      return parsed;
    });
  }

  async topicMessagesPage(topicId: string, afterSeq: number, limit: number): Promise<TopicMessage[]> {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new Error("mirror topic cursor is invalid");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("mirror topic page limit is invalid");
    const { body } = await this.json(`/api/v1/topics/${encodeURIComponent(topicId)}/messages?sequencenumber=gte:${afterSeq + 1}&limit=${limit}&order=asc`);
    let previous = afterSeq;
    return array(body.messages, "messages").map((message) => {
      const parsed = topicMessage(message);
      if (parsed.sequenceNumber <= previous) throw new Error("mirror topic sequence numbers are invalid");
      previous = parsed.sequenceNumber;
      return parsed;
    });
  }

  async latestTopicMessages(topicId: string, limit: number): Promise<TopicMessage[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("mirror topic page limit is invalid");
    const { body } = await this.json(`/api/v1/topics/${encodeURIComponent(topicId)}/messages?order=desc&limit=${limit}`);
    return array(body.messages, "messages").map(topicMessage);
  }

  async topicHeadSequence(topicId: string): Promise<number> {
    const { body } = await this.json(`/api/v1/topics/${encodeURIComponent(topicId)}/messages?order=desc&limit=1`);
    const messages = array(body.messages, "messages");
    if (messages.length === 0) return 0;
    return topicMessage(messages[0]!).sequenceNumber;
  }

  async topicMessage(topicId: string, sequenceNumber: number): Promise<TopicMessage | null> {
    if (!Number.isSafeInteger(sequenceNumber) || sequenceNumber < 1) throw new Error("mirror topic sequence number is invalid");
    const response = await this.request(url(this.base, `/api/v1/topics/${encodeURIComponent(topicId)}/messages/${sequenceNumber}`), { signal: AbortSignal.timeout(this.timeoutMs) });
    if (response.status === 404) return null;
    const body = await readBody(response);
    if (!response.ok) throw new MirrorError(`mirror ${response.status}: ${JSON.stringify(body)}`);
    return topicMessage(body);
  }

  async payerWasCreatedBy(payerAccountId: string, sponsorAccountId: string): Promise<boolean> {
    const { body: account } = await this.json(`/api/v1/accounts/${encodeURIComponent(payerAccountId)}`);
    if (typeof account.created_timestamp !== "string" || sec(account.created_timestamp) === null) throw new Error("mirror account created_timestamp is invalid");
    const { body } = await this.json(`/api/v1/transactions?timestamp=${encodeURIComponent(account.created_timestamp)}`);
    const transactions = array(body.transactions, "transactions");
    return transactions.some((transaction) => typeof transaction.transaction_id === "string" && transaction.transaction_id.startsWith(`${sponsorAccountId}-`));
  }

  /** Live accounts whose key is exactly this compressed ECDSA key (the mirror node's `account.publickey` filter, at most five). */
  async accountsByPublicKey(publicKey: string): Promise<string[]> {
    if (!/^(?:02|03)[0-9a-f]{64}$/i.test(publicKey)) throw new Error("account key query is invalid");
    const wanted = publicKey.toLowerCase();
    const { body } = await this.json(`/api/v1/accounts?account.publickey=${wanted}&limit=5`);
    return array(body.accounts, "accounts")
      .filter((account) => account.deleted !== true && typeof account.account === "string" && account.key?._type === "ECDSA_SECP256K1" && typeof account.key.key === "string" && account.key.key.toLowerCase() === wanted)
      .map((account) => account.account as string);
  }

  /** The account the web sponsor created for this key, if the mirror node already shows one: the answer to "did my earlier attempt succeed". */
  async sponsoredAccountFor(publicKey: string, sponsorAccountId: string): Promise<string | null> {
    for (const accountId of await this.accountsByPublicKey(publicKey)) if (await this.payerWasCreatedBy(accountId, sponsorAccountId)) return accountId;
    return null;
  }

  /** The consensus outcome of one account-create transaction, from its own id: null while the mirror node has no record of it. A duplicate-submission record is not an outcome. */
  async accountCreateResult(transactionId: string): Promise<{ result: string; accountId: string | null } | null> {
    if (!/^0\.0\.\d+@\d+\.\d+$/.test(transactionId)) throw new Error("account-create transaction id is invalid");
    const response = await this.request(url(this.base, `/api/v1/transactions/${encodeURIComponent(mirrorTransactionId(transactionId))}`), { signal: AbortSignal.timeout(this.timeoutMs) });
    if (response.status === 404) return null;
    const body = await readBody(response);
    if (!response.ok) throw new MirrorError(`mirror ${response.status}: ${JSON.stringify(body)}`);
    const creates = array(body.transactions, "transactions").filter((transaction) => transaction.name === "CRYPTOCREATEACCOUNT" && transaction.scheduled !== true && (transaction.nonce === undefined || transaction.nonce === 0) && transaction.result !== "DUPLICATE_TRANSACTION");
    if (creates.length === 0) return null;
    const create = creates.find((transaction) => transaction.result === "SUCCESS") ?? creates[0]!;
    if (typeof create.result !== "string") throw new Error("mirror account create transaction is invalid");
    const accountId = typeof create.entity_id === "string" && /^0\.0\.\d+$/.test(create.entity_id) ? create.entity_id : null;
    return { result: create.result, accountId: create.result === "SUCCESS" ? accountId : null };
  }

  async transactionById(transactionId: string): Promise<{ result: string; scheduleId: string | null; consensusTimestamp: string | null } | null> {
    const response = await this.request(url(this.base, `/api/v1/transactions/${encodeURIComponent(mirrorTransactionId(transactionId))}`), { signal: AbortSignal.timeout(this.timeoutMs) });
    if (response.status === 404) return null;
    const body = await readBody(response);
    if (!response.ok) throw new MirrorError(`mirror ${response.status}: ${JSON.stringify(body)}`);
    const transactions = array(body.transactions, "transactions");
    const create = transactions.find((transaction) => transaction.name === "SCHEDULECREATE" && transaction.scheduled === false && (transaction.nonce === undefined || transaction.nonce === 0));
    if (create === undefined || typeof create.result !== "string") throw new Error("mirror schedule create transaction is invalid");
    return { result: create.result, scheduleId: typeof create.entity_id === "string" ? create.entity_id : null, consensusTimestamp: typeof create.consensus_timestamp === "string" ? create.consensus_timestamp : null };
  }

  async scheduledInnerResult(transactionId: string): Promise<string | null> {
    const response = await this.request(url(this.base, `/api/v1/transactions/${encodeURIComponent(mirrorTransactionId(transactionId))}?scheduled=true`), { signal: AbortSignal.timeout(this.timeoutMs) });
    if (response.status === 404) return null;
    const body = await readBody(response);
    if (!response.ok) throw new MirrorError(`mirror ${response.status}: ${JSON.stringify(body)}`);
    const transactions = array(body.transactions, "transactions");
    if (transactions.length === 0) return null;
    const transaction = transactions[0]!;
    if (transaction.name !== "CONTRACTCALL" || transaction.scheduled !== true || typeof transaction.result !== "string") throw new Error("mirror scheduled transaction is invalid");
    return transaction.result;
  }

  /** The schedule's executed timestamp identifies its scheduled inner transaction. */
  async scheduledInnerResultAt(consensusTimestamp: string): Promise<string | null> {
    if (!/^\d+\.\d{1,9}$/.test(consensusTimestamp)) throw new Error("mirror execution timestamp is invalid");
    const { body } = await this.json(`/api/v1/transactions?timestamp=${encodeURIComponent(consensusTimestamp)}`);
    const transactions = array(body.transactions, "transactions");
    const transaction = transactions.find((item) => item.consensus_timestamp === consensusTimestamp && item.scheduled === true);
    if (transaction === undefined) return null;
    if (transaction.name !== "CONTRACTCALL" || typeof transaction.result !== "string") throw new Error("mirror scheduled transaction is invalid");
    return transaction.result;
  }

  async latestTransactionTimestamp(): Promise<bigint> {
    const { body } = await this.json("/api/v1/transactions?limit=1&order=desc");
    const transactions = array(body.transactions, "transactions");
    if (transactions.length !== 1) throw new Error("mirror latest transaction is missing");
    return consensusSec(transactions[0]!.consensus_timestamp);
  }

  /** Counts only successful CryptoCreate records paid by the web sponsor. */
  async createdBySponsorSince(sponsorAccountId: string, sinceMs: number): Promise<number> {
    if (!/^0\.0\.\d+$/.test(sponsorAccountId) || !Number.isSafeInteger(sinceMs)) throw new Error("account-create query is invalid");
    const since = Math.floor(sinceMs / 1000);
    const transactions = await this.pages(`/api/v1/transactions?account.id=${encodeURIComponent(sponsorAccountId)}&timestamp=gte:${since}&transactiontype=CRYPTOCREATEACCOUNT&result=success&limit=100&order=asc`, "transactions");
    return transactions.filter((transaction) => transaction.name === "CRYPTOCREATEACCOUNT" && transaction.result === "SUCCESS" && typeof transaction.transaction_id === "string" && transaction.transaction_id.startsWith(`${sponsorAccountId}-`)).length;
  }

  /**
   * Dry-runs a contract call. The mirror wants `value` as a JSON number (since 04.12.2026 it rejects a string with 400 "Bad Request").
   * Only a Hedera status code (CONTRACT_REVERT_EXECUTED and the like) is a failed simulation; any other 400 is a request the mirror
   * could not read and throws, so a client bug never turns every pitch into a "simulation revert".
   */
  async simulateContractCall(input: { from: string; to: string; valueTinybar: bigint; data: string }): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (input.valueTinybar < 0n || input.valueTinybar > BigInt(Number.MAX_SAFE_INTEGER)) throw new MirrorError("simulation value is out of the JSON number range");
    const response = await this.request(url(this.base, "/api/v1/contracts/call"), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: input.from, to: input.to, value: Number(input.valueTinybar), data: input.data, block: "latest" }), signal: AbortSignal.timeout(this.timeoutMs),
    });
    const body = await readBody(response);
    if (response.status === 400) {
      const messages = body._status?.messages;
      const message = Array.isArray(messages) && typeof messages[0]?.message === "string" ? messages[0].message : "";
      if (/^[A-Z][A-Z0-9_]+$/.test(message)) return { ok: false, reason: message };
      throw new MirrorError(`mirror 400: simulation request rejected (${message || "no status"})`);
    }
    if (!response.ok) throw new MirrorError(`mirror ${response.status}: ${JSON.stringify(body)}`);
    return { ok: true };
  }
}
