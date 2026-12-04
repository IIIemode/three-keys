import { readFile } from "node:fs/promises";
import { ServiceError, type CreateAttempt, type IpLimitStorePort, type VisitorStorePort } from "@three-keys/application";
import { AsyncMutex } from "./asyncMutex.js";
import { writeAtomicJson } from "./atomicJson.js";

/** A missing file is an empty store; an unreadable or malformed one means the state cannot be trusted. */
async function readState<T>(path: string, fallback: T, valid: (value: unknown) => value is T): Promise<T> {
  let text: string;
  try { text = await readFile(path, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback; throw new ServiceError("web state unavailable", 503); }
  try { const value: unknown = JSON.parse(text); if (valid(value)) return value; } catch { /* fall through */ }
  throw new ServiceError("web state unavailable", 503);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isKeyMap = (value: unknown): value is Record<string, string> => isRecord(value) && Object.values(value).every((item) => typeof item === "string" && /^0\.0\.\d+$/.test(item));
const isAttemptMap = (value: unknown): value is Record<string, CreateAttempt> => isRecord(value) && Object.entries(value).every(([publicKey, item]) => isRecord(item) && item.publicKey === publicKey && typeof item.transactionId === "string" && /^0\.0\.\d+@\d+\.\d+$/.test(item.transactionId) && Number.isSafeInteger(item.startedAtMs));
const isIpCounts = (value: unknown): value is Record<string, number[]> => isRecord(value) && Object.values(value).every((item) => Array.isArray(item) && item.every((at) => Number.isSafeInteger(at)));

/**
 * publicKey -> accountId for every account this server created; also answers "was this payer sponsored".
 * Creations still in flight live in their own file (publicKey -> attempt), so the account file keeps its shape across versions.
 * `save` writes the account first and drops the attempt second: a crash in between leaves a harmless attempt next to a known account.
 */
export class FileVisitorStore implements VisitorStorePort {
  private readonly mutex = new AsyncMutex();
  private known: Record<string, string> | null = null;
  private open: Record<string, CreateAttempt> | null = null;
  constructor(private readonly path: string, private readonly attemptsPath: string) {}

  private async load(): Promise<Record<string, string>> { return this.known ??= await readState(this.path, {}, isKeyMap); }
  private async loadAttempts(): Promise<Record<string, CreateAttempt>> { return this.open ??= await readState(this.attemptsPath, {}, isAttemptMap); }
  async accountFor(publicKey: string): Promise<string | null> { return this.mutex.run(async () => (await this.load())[publicKey] ?? null); }
  async hasAccount(accountId: string): Promise<boolean> { return this.mutex.run(async () => Object.values(await this.load()).includes(accountId)); }
  async save(publicKey: string, accountId: string): Promise<void> {
    await this.mutex.run(async () => {
      const next = { ...(await this.load()), [publicKey]: accountId }; await writeAtomicJson(this.path, next); this.known = next;
      await this.dropAttempt(publicKey);
    });
  }
  async attemptFor(publicKey: string): Promise<CreateAttempt | null> { return this.mutex.run(async () => (await this.loadAttempts())[publicKey] ?? null); }
  async beginAttempt(attempt: CreateAttempt): Promise<void> {
    await this.mutex.run(async () => { const next = { ...(await this.loadAttempts()), [attempt.publicKey]: attempt }; await writeAtomicJson(this.attemptsPath, next); this.open = next; });
  }
  async clearAttempt(publicKey: string): Promise<void> { await this.mutex.run(() => this.dropAttempt(publicKey)); }
  private async dropAttempt(publicKey: string): Promise<void> {
    const attempts = await this.loadAttempts(); if (!(publicKey in attempts)) return;
    const { [publicKey]: _gone, ...rest } = attempts; await writeAtomicJson(this.attemptsPath, rest); this.open = rest;
  }
}

/** Account creations per client address (epoch ms), the faucet's own record next to the mirror node's. */
export class FileIpLimitStore implements IpLimitStorePort {
  private readonly mutex = new AsyncMutex();
  constructor(private readonly path: string) {}
  async read(): Promise<Record<string, number[]>> { return this.mutex.run(() => readState(this.path, {}, isIpCounts)); }
  async save(value: Record<string, number[]>): Promise<void> { await this.mutex.run(() => writeAtomicJson(this.path, value)); }
}
