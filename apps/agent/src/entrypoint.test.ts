import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const policy = { treasuryAccountId: "0.0.999", treasuryEvmAddress: `0x${"0".repeat(37)}3e7`, routerEvmAddress: `0x${"b".repeat(40)}`, swapSelector: "0x7ff36ab5", whbarEvmAddress: `0x${"c".repeat(40)}`, tokenEvmAddress: { USDC: `0x${"d".repeat(40)}`, SAUCE: `0x${"e".repeat(40)}` }, perPitchCapTinybar: "1000", dailyCapTinybar: "10000", maxSlippageBps: 200, maxQuoteAgeMs: 60000, maxDeadlineWindowSec: 900, maxGas: "2000000", maxTxFeeTinybar: "200000000", maxPegDeviationBps: 50, maxPegAgeMs: 120000, maxScheduleLifetimeSec: 600 };
const agentConfig = (keyPath: string, sepoliaKeyPath: string, overrides: Record<string, unknown> = {}) => ({ agent: "claude", dataDir: join(dirname(keyPath), "data"), keyPath, sepoliaKeyPath, feeAccountId: "0.0.1", treasuryId: "0.0.999", proposerAccountId: "0.0.2", proposerPublicKey: `02${"a".repeat(64)}`, parentEnsName: "threekeys.eth", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3", heartbeats: "0.0.4" }, mirrorUrl: "http://unused", ensRpcUrl: "http://unused", ethereumPrimaryRpc: "http://unused", ethereumBackupRpc: "http://unused", llm: { baseUrl: "http://unused", authEnv: "TEST_LLM_KEY", authScheme: "Bearer", model: "x", maxTokens: 8000, maxTokensParam: "max_tokens", timeoutMs: 1, llmDailyCapTotal: 1, llmDailyCapPerVisitor: 1 }, ens: {}, policy, ...overrides });
const proposerConfig = () => ({ dataDir: "/tmp/proposer", treasuryId: "0.0.999", proposerAccountId: "0.0.2", proposerPublicKey: `02${"a".repeat(64)}`, parentEnsName: "threekeys.eth", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" }, mirrorUrl: "http://unused", ensRpcUrl: "http://unused", ethereumPrimaryRpc: "http://unused", ethereumBackupRpc: "http://unused", policy, minPitchTinybar: "100", dailyCapTinybar: "10000", maxSchedulesPerDay: 3, maxProposalsPerPayerPerDay: 3, extraAllowedPayers: [], visitorSponsorAccountIds: [], maxSchedulesPerHour: 8, llmDailyCapPerVisitor: 3, llmDailyCapTotal: 3, proposerSlippageBps: 100, gas: "300000", innerMaxFeeTinybar: "100000000", scheduleLifetimeSec: 540, maxRequestAgeSec: 300 });

// Generous bounds: the point is "the process exits instead of hanging", not speed; a loaded CI box needs headroom.
const SPAWN_TIMEOUT_MS = 120_000; // cold TypeScript start on a loaded 4-core machine took 42 s

function run(entry: string, args: string[], env: Record<string, string> = {}): { code: number | null; output: string } {
  const child = spawnSync(process.execPath, ["--experimental-transform-types", "--import", "./scripts/setup/ts-resolve.mjs", entry, ...args], { cwd: root, env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });
  if (child.error !== undefined) throw child.error;
  if (child.signal !== null) throw new Error(`${entry} did not exit within ${SPAWN_TIMEOUT_MS / 1000} seconds`);
  return { code: child.status, output: `${child.stdout ?? ""}${child.stderr ?? ""}` };
}

describe("production TypeScript entry points", () => {
  it.each([
    ["agent", "apps/agent/src/main.ts"],
    ["proposer", "apps/proposer/src/main.ts"],
  ])("%s prints usage and exits 1 with no arguments", async (_name, entry) => {
    const result = await run(entry, []);
    expect(result.code).toBe(1); expect(result.output).toContain("usage:");
  }, SPAWN_TIMEOUT_MS + 10_000);
  it("agent refuses to start and exits 1 for a mode-0644 Hedera key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-entry-")); const keyPath = join(dir, "hedera.key"); const sepoliaPath = join(dir, "sepolia.key"); const configPath = join(dir, "agent.json");
    await writeFile(keyPath, "not-a-key"); await chmod(keyPath, 0o644); await writeFile(sepoliaPath, "not-a-key"); await chmod(sepoliaPath, 0o600); await writeFile(configPath, JSON.stringify(agentConfig(keyPath, sepoliaPath)));
    const result = await run("apps/agent/src/main.ts", [configPath]);
    expect(result.code).toBe(1); expect(result.output).toContain("agent key file permissions invalid");
  }, SPAWN_TIMEOUT_MS + 10_000);
  it("agent reports only the missing LLM variable name", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-entry-")); const keyPath = join(dir, "hedera.key"); const sepoliaPath = join(dir, "sepolia.key"); const configPath = join(dir, "agent.json");
    await writeFile(keyPath, "not-a-key"); await chmod(keyPath, 0o600); await writeFile(sepoliaPath, "not-a-key"); await chmod(sepoliaPath, 0o600); await writeFile(configPath, JSON.stringify(agentConfig(keyPath, sepoliaPath)));
    const result = await run("apps/agent/src/main.ts", [configPath]);
    expect(result.code).toBe(1); expect(result.output).toContain("LLM key environment variable TEST_LLM_KEY is missing");
  }, SPAWN_TIMEOUT_MS + 10_000);
  it("never logs the provided LLM sentinel during a full startup refusal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-entry-")); const keyPath = join(dir, "hedera.key"); const sepoliaPath = join(dir, "sepolia.key"); const configPath = join(dir, "agent.json"); const privateKey = randomBytes(32).toString("hex");
    await writeFile(keyPath, privateKey); await chmod(keyPath, 0o600); await writeFile(sepoliaPath, "not-read"); await chmod(sepoliaPath, 0o600); await writeFile(configPath, JSON.stringify(agentConfig(keyPath, sepoliaPath, { policy: { ...policy, maxQuoteAgeMs: 60001 } })));
    const sentinel = "LLM_SENTINEL_VALUE"; const result = await run("apps/agent/src/main.ts", [configPath], { TEST_LLM_KEY: sentinel });
    expect(result.code).toBe(1); expect(result.output).not.toContain(sentinel);
  }, SPAWN_TIMEOUT_MS + 10_000);
  it("closes the agent client and exits 1 when ENS startup fails after client construction", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-entry-")); const keyPath = join(dir, "hedera.key"); const sepoliaPath = join(dir, "sepolia.key"); const configPath = join(dir, "agent.json"); const privateKey = randomBytes(32).toString("hex");
    await writeFile(keyPath, privateKey); await chmod(keyPath, 0o600); await writeFile(sepoliaPath, randomBytes(32).toString("hex")); await chmod(sepoliaPath, 0o600);
    await writeFile(configPath, JSON.stringify(agentConfig(keyPath, sepoliaPath, { mirrorUrl: "http://127.0.0.1:9", ensRpcUrl: "http://127.0.0.1:9" })));
    const result = await run("apps/agent/src/main.ts", [configPath], { TEST_LLM_KEY: "dummy" });
    expect(result.code).toBe(1); expect(result.output).toContain("fetch failed"); expect(result.output).not.toContain(privateKey);
  }, SPAWN_TIMEOUT_MS + 10_000);
  it("refuses an unsafe Sepolia key even when the Hedera key is safe", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-entry-")); const keyPath = join(dir, "hedera.key"); const sepoliaPath = join(dir, "sepolia.key"); const configPath = join(dir, "agent.json");
    await writeFile(keyPath, "not-a-key"); await chmod(keyPath, 0o600); await writeFile(sepoliaPath, "not-a-key"); await chmod(sepoliaPath, 0o644); await writeFile(configPath, JSON.stringify(agentConfig(keyPath, sepoliaPath)));
    const result = await run("apps/agent/src/main.ts", [configPath]);
    expect(result.code).toBe(1); expect(result.output).toContain("agent key file permissions invalid");
  }, SPAWN_TIMEOUT_MS + 10_000);
  it("proposer refuses to start and exits 1 without operator environment", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-entry-")); const configPath = join(dir, "proposer.json"); await writeFile(configPath, JSON.stringify(proposerConfig()));
    const result = await run("apps/proposer/src/main.ts", [configPath]);
    expect(result.code).toBe(1); expect(result.output).toContain("proposer operator environment is missing");
  }, SPAWN_TIMEOUT_MS + 10_000);
  it("closes the proposer client and exits 1 when ENS startup fails after client construction", async () => {
    const dir = await mkdtemp(join(tmpdir(), "three-keys-entry-")); const configPath = join(dir, "proposer.json"); const operatorKey = randomBytes(32).toString("hex");
    await writeFile(configPath, JSON.stringify({ ...proposerConfig(), dataDir: join(dir, "data"), mirrorUrl: "http://127.0.0.1:9", ensRpcUrl: "http://127.0.0.1:9" }));
    const result = await run("apps/proposer/src/main.ts", [configPath], { HEDERA_OPERATOR_ID: "0.0.2", HEDERA_OPERATOR_KEY: operatorKey });
    expect(result.code).toBe(1); expect(result.output).toContain("fetch failed"); expect(result.output).not.toContain(operatorKey);
  }, SPAWN_TIMEOUT_MS + 10_000);
});
