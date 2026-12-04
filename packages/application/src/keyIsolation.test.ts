import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

async function sources(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => entry.isDirectory() ? sources(join(root, entry.name)) : entry.name.endsWith(".ts") ? [join(root, entry.name)] : []));
  return nested.flat();
}

describe("I6 key isolation", () => {
  it("allows only apps/agent to import the signer adapter or read agent key paths", async () => {
    const root = process.cwd(); const files = (await sources(join(root, "packages")).then((packageFiles) => sources(join(root, "apps")).then((appFiles) => [...packageFiles, ...appFiles]))).filter((file) => file.includes("/src/") && !file.endsWith(".test.ts"));
    const offenders: string[] = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      if ((source.includes('"./hedera/signer.js"') || source.includes('"@three-keys/infrastructure"') && source.includes("HederaScheduleSigner")) && file !== join(root, "apps/agent/src/main.ts") && !file.endsWith("hedera/signer.ts") && !file.endsWith("hedera/signer.test.ts") && !file.endsWith("infrastructure/src/index.ts")) offenders.push(file);
      if (/readFile\([^)]*key/i.test(source) && file !== join(root, "apps/agent/src/main.ts") && file !== join(root, "apps/web/src/main.ts")) offenders.push(file);
      if (file.includes("apps/proposer/") && (source.includes("apps/agent") || source.includes("createTestnetAgentClient"))) offenders.push(file);
      if (file.includes("apps/proposer/") && /sepoliaKeyPath|sepolia\.key/i.test(source)) offenders.push(file);
      if (file.includes("apps/web/") && /HederaScheduleSigner|createTestnetAgentClient|createTestnetProposerClient|sepolia\.key|\/etc\/three-keys\/keys\/(claude|gpt|gemini)|HEDERA_OPERATOR_KEY/.test(source)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
