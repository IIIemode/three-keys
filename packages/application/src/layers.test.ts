import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Clean Architecture: domain and application hold no platform or adapter code. Tests and the test kit may use node.
async function productionSources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => entry.isDirectory() ? productionSources(join(dir, entry.name)) : entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith("TestKit.ts") ? [join(dir, entry.name)] : []));
  return nested.flat();
}

describe("inner layers", () => {
  it("domain and application import no node module, SDK or infrastructure adapter", async () => {
    const root = process.cwd(); const offenders: string[] = [];
    for (const layer of ["packages/domain/src", "packages/application/src"]) {
      for (const file of await productionSources(join(root, layer))) {
        const source = await readFile(file, "utf8");
        if (/from\s+["'](node:|@three-keys\/infrastructure|@hiero-ledger\/|viem)/.test(source) || /import\(\s*["']node:/.test(source)) offenders.push(file.slice(root.length + 1));
      }
    }
    expect(offenders).toEqual([]);
  });
});
