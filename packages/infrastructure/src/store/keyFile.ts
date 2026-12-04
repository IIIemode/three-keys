import { lstat } from "node:fs/promises";

/** A key file is usable only when it is a regular file (not a link), owned by this user, and unreadable to others. */
export async function keyFileIsSafe(path: string): Promise<boolean> {
  try {
    const stat = await lstat(path);
    return typeof process.geteuid === "function" && stat.isFile() && stat.uid === process.geteuid() && (stat.mode & 0o077) === 0;
  } catch { return false; }
}
