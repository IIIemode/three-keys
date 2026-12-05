import { lstat } from "node:fs/promises";

/** A key file is usable only when it is a regular file (not a link), owned by this user, and unreadable to others. */
export async function keyFileIsSafe(path: string): Promise<boolean> {
  try {
    const stat = await lstat(path);
    return typeof process.geteuid === "function" && stat.isFile() && stat.uid === process.geteuid() && (stat.mode & 0o077) === 0;
  } catch { return false; }
}

/** Files node was told to load secrets from: `--env-file` and `--env-file-if-exists`, in the `=path` and `path` forms (NODE_OPTIONS may not carry them). */
export function envFileArgs(execArgv: readonly string[]): string[] {
  const files: string[] = [];
  for (const [index, arg] of execArgv.entries()) {
    const flag = /^(--env-file|--env-file-if-exists)(=(.*))?$/.exec(arg);
    if (flag === null) continue;
    const path = flag[2] === undefined ? execArgv[index + 1] : flag[3];
    if (path !== undefined) files.push(path);
  }
  return files;
}

/** The first env file from `execArgv` that is not a regular file of this user with mode 600, or null when all are safe. */
export async function unsafeEnvFile(execArgv: readonly string[]): Promise<string | null> {
  for (const path of envFileArgs(execArgv)) if (!(await keyFileIsSafe(path))) return path;
  return null;
}
