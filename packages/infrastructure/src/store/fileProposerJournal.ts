import { readFile } from "node:fs/promises";
import type { ProposalRecord, ProposerJournal, ProposerJournalPort } from "@three-keys/application";
import { AsyncMutex } from "./asyncMutex.js";
import { writeAtomicJson } from "./atomicJson.js";

function bigint(value: unknown): bigint | null { try { return typeof value === "string" && /^-?[0-9]+$/.test(value) ? BigInt(value) : null; } catch { return null; } }
function body(value: unknown): ProposalRecord["body"] | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const fields = ["payableTinybar", "maxTransactionFeeTinybar", "amountOutMin", "deadlineSec", "gas", "expirationSec"] as const;
  const parsed = Object.fromEntries(fields.map((field) => [field, bigint(raw[field])])) as Record<typeof fields[number], bigint | null>;
  if (fields.some((field) => parsed[field] === null)) return null;
  return { ...raw, ...parsed } as unknown as ProposalRecord["body"];
}
function record(value: unknown): ProposalRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const amount = bigint(raw.amountTinybar); const validStart = bigint(raw.validStartSec);
  const decodedBody = body(raw.body);
  const expiration = raw.expirationSec === undefined ? undefined : bigint(raw.expirationSec);
  // The verdict topic is read from this sequence on: a corrupt value would skip or replay verdicts, so it fails the load.
  if (raw.verdictsFrom !== undefined && (!Number.isSafeInteger(raw.verdictsFrom) || (raw.verdictsFrom as number) < 0)) return null;
  if (typeof raw.pitchId !== "string" || !Number.isSafeInteger(raw.requestSeq) || typeof raw.requestPayer !== "string" || (raw.target !== "USDC" && raw.target !== "SAUCE") || amount === null || !Number.isSafeInteger(raw.createdAtMs) || validStart === null || typeof raw.state !== "string" || decodedBody === null || expiration === null) return null;
  return { ...raw, amountTinybar: amount, validStartSec: validStart, expirationSec: expiration, ...(decodedBody === undefined ? {} : { body: decodedBody }) } as unknown as ProposalRecord;
}
function decode(value: unknown): ProposerJournal {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("invalid proposer journal");
  const raw = value as Record<string, unknown>;
  if (!Number.isSafeInteger(raw.requestCursor) || (raw.requestCursor as number) < 0 || !Number.isSafeInteger(raw.verdictCursor) || (raw.verdictCursor as number) < 0 || !Array.isArray(raw.proposals) || !Array.isArray(raw.skips)) throw new Error("invalid proposer journal");
  const proposals = raw.proposals.map(record);
  if (proposals.some((entry) => entry === null) || raw.skips.some((entry) => typeof entry !== "object" || entry === null)) throw new Error("invalid proposer journal");
  if (raw.skipCount !== undefined && (!Number.isSafeInteger(raw.skipCount) || (raw.skipCount as number) < 0)) throw new Error("invalid proposer journal");
  if (raw.sponsoredPayers !== undefined && (!Array.isArray(raw.sponsoredPayers) || raw.sponsoredPayers.some((payer) => typeof payer !== "string"))) throw new Error("invalid proposer journal");
  return {
    requestCursor: raw.requestCursor as number, verdictCursor: raw.verdictCursor as number,
    proposals: proposals as ProposalRecord[], skips: raw.skips as ProposerJournal["skips"],
    skipCount: (raw.skipCount as number | undefined) ?? (raw.skips as unknown[]).length,
    sponsoredPayers: (raw.sponsoredPayers as string[] | undefined) ?? [],
  };
}
function encode(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(encode);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)]));
  return value;
}

/** A journal is one atomic JSON document; callers serialize transitions through this adapter. */
export class FileProposerJournal implements ProposerJournalPort {
  private readonly mutex = new AsyncMutex();
  constructor(private readonly path: string) {}
  async load(): Promise<ProposerJournal | null> {
    return this.mutex.run(async () => {
      try { return decode(JSON.parse(await readFile(this.path, "utf8"))); }
      catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    });
  }
  async save(journal: ProposerJournal): Promise<void> { await this.mutex.run(() => writeAtomicJson(this.path, encode(journal))); }
}
