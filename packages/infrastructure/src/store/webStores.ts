import { readFile } from "node:fs/promises";
import { ServiceError, type IpLimitStorePort, type VisitorStorePort } from "@three-keys/application";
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
const isIpCounts = (value: unknown): value is Record<string, number[]> => isRecord(value) && Object.values(value).every((item) => Array.isArray(item) && item.every((at) => Number.isSafeInteger(at)));

/** publicKey -> accountId for every account this server created; also answers "was this payer sponsored". */
export class FileVisitorStore implements VisitorStorePort {
  private readonly mutex = new AsyncMutex();
  private known: Record<string, string> | null = null;
  constructor(private readonly path: string) {}

  private async load(): Promise<Record<string, string>> { return this.known ??= await readState(this.path, {}, isKeyMap); }
  async accountFor(publicKey: string): Promise<string | null> { return this.mutex.run(async () => (await this.load())[publicKey] ?? null); }
  async hasAccount(accountId: string): Promise<boolean> { return this.mutex.run(async () => Object.values(await this.load()).includes(accountId)); }
  async save(publicKey: string, accountId: string): Promise<void> {
    await this.mutex.run(async () => { const next = { ...(await this.load()), [publicKey]: accountId }; await writeAtomicJson(this.path, next); this.known = next; });
  }
}

/** Account creations per client address (epoch ms), the faucet's own record next to the mirror node's. */
export class FileIpLimitStore implements IpLimitStorePort {
  private readonly mutex = new AsyncMutex();
  constructor(private readonly path: string) {}
  async read(): Promise<Record<string, number[]>> { return this.mutex.run(() => readState(this.path, {}, isIpCounts)); }
  async save(value: Record<string, number[]>): Promise<void> { await this.mutex.run(() => writeAtomicJson(this.path, value)); }
}
