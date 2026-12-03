import { link, open, readFile, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";

export type LockProcess = { pid: number; kill(pid: number, signal: 0): void };
function dead(pid: number, control: LockProcess): boolean { try { control.kill(pid, 0); return false; } catch (error: unknown) { return (error as NodeJS.ErrnoException).code === "ESRCH"; } }
const EXISTS = "agent worker lock already exists";
export async function takeOverStaleLock(path: string, stalePidText: string): Promise<void> {
  const aside = `${path}.stale-${randomUUID()}`;
  try { await rename(path, aside); } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(EXISTS); throw error; }
  const moved = (await readFile(aside, "utf8")).trim();
  if (moved !== stalePidText) { await link(aside, path).catch(() => {}); await unlink(aside); throw new Error(EXISTS); }
  await unlink(aside);
}
export async function acquireLock(dataDir: string, log: (message: string) => void, control: LockProcess = process): Promise<string> {
  const path = `${dataDir}/worker.lock`;
  let existing: string | null = null;
  try { existing = (await readFile(path, "utf8")).trim(); } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (existing !== null) { const pid = Number(existing); if (!/^[1-9][0-9]*$/.test(existing) || !Number.isSafeInteger(pid) || !dead(pid, control)) throw new Error(EXISTS); await takeOverStaleLock(path, existing); log(`stale worker lock from pid ${pid}; taking over`); }
  const handle = await open(path, "wx", 0o600).catch((error: unknown) => { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(EXISTS); throw error; });
  try { await handle.writeFile(`${control.pid}\n`); await handle.sync(); } finally { await handle.close(); }
  return path;
}
export async function releaseLock(path: string): Promise<void> { try { await unlink(path); } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } }
