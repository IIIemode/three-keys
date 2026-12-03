import { randomUUID } from "node:crypto";
import { open, rename } from "node:fs/promises";

type AtomicHandle = { writeFile(data: string): Promise<void>; sync(): Promise<void>; close(): Promise<void> };
export type AtomicJsonOperations = {
  open(path: string, flags: string, mode: number): Promise<AtomicHandle>;
  rename(from: string, to: string): Promise<void>;
  randomUUID(): string;
  pid: number;
};

const defaultOperations: AtomicJsonOperations = { open, rename, randomUUID, pid: process.pid };

export async function writeAtomicJson(path: string, value: unknown, operations: AtomicJsonOperations = defaultOperations): Promise<void> {
  const temp = `${path}.${operations.pid}.${operations.randomUUID()}.tmp`;
  const handle = await operations.open(temp, "w", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await operations.rename(temp, path);
}
