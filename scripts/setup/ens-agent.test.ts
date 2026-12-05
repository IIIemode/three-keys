import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./ens-agent.ts", import.meta.url));
const KEY = `0x${"11".repeat(32)}\n`;
const homes: string[] = [];

// A HOME with all three agent Sepolia keys as safe files; `tweak` makes one of them unsafe.
function homeWith(tweak: (keysDir: string) => void): string {
  const home = mkdtempSync(join(tmpdir(), "tk-ens-agent-"));
  homes.push(home);
  const keysDir = join(home, ".config", "three-keys", "keys");
  mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  for (const slot of ["a", "b", "c"]) writeFileSync(join(keysDir, `agent-${slot}-sepolia.key`), KEY, { mode: 0o600 });
  tweak(keysDir);
  return home;
}

function keygen(home: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, "keygen"], { env: { ...process.env, HOME: home }, timeout: 25_000 }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, stdout, stderr });
    });
  });
}

afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

describe("ens-agent setup key loading", () => {
  it("refuses an existing agent Sepolia key readable by others and prints no address", async () => {
    const result = await keygen(homeWith((dir) => chmodSync(join(dir, "agent-b-sepolia.key"), 0o644)));
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("key file for gpt must be a regular file owned by this user with mode 600");
    expect(result.stdout).not.toMatch(/0x[0-9a-fA-F]{40}/);
  });

  it("refuses an agent Sepolia key that is a symlink", async () => {
    const result = await keygen(homeWith((dir) => {
      writeFileSync(join(dir, "elsewhere.key"), KEY, { mode: 0o600 });
      rmSync(join(dir, "agent-c-sepolia.key"));
      symlinkSync(join(dir, "elsewhere.key"), join(dir, "agent-c-sepolia.key"));
    }));
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("key file for gemini must be a regular file");
  });

  it("prints the three addresses when every key file is safe", async () => {
    const result = await keygen(homeWith(() => {}));
    expect(result.code).toBe(0);
    expect(Object.keys(JSON.parse(result.stdout))).toEqual(["claude", "gpt", "gemini"]);
  });
});
