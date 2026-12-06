import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { policy } from "./policy.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const plain = (value: unknown): unknown => typeof value === "bigint" ? value.toString() : Array.isArray(value) ? value.map(plain) : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)])) : value;
const json = (value: unknown): string => `${JSON.stringify(plain(value), null, 2)}\n`;

export async function generateConfigs(outDir = join(root, "deploy"), deployPath = join(root, "deploy/testnet.json")): Promise<void> {
  const deploy = JSON.parse(await (await import("node:fs/promises")).readFile(deployPath, "utf8")) as Record<string, any>;
  const shared = { treasuryId: deploy.treasury, proposerAccountId: deploy.operator, proposerPublicKey: deploy.operatorPublicKey, parentEnsName: deploy.ens.parentName, topics: deploy.topics, mirrorUrl: "https://testnet.mirrornode.hedera.com", ensRpcUrl: "https://ethereum-sepolia-rpc.publicnode.com", ethereumPrimaryRpc: "https://ethereum-rpc.publicnode.com", ethereumBackupRpc: "https://eth.drpc.org", policy: policy(deploy.treasury) };
  const llms = {
    claude: { baseUrl: "https://fal.run/openrouter/router/openai/v1/chat/completions", authScheme: "Key", authEnv: "FAL_KEY", model: "anthropic/claude-sonnet-5.5", maxTokensParam: "max_tokens" },
    gpt: { baseUrl: "https://api.openai.com/v1/chat/completions", authScheme: "Bearer", authEnv: "OPENAI_PERSONAL_API_KEY", model: "gpt-6.2-sol", maxTokensParam: "max_completion_tokens" },
    gemini: { baseUrl: "https://fal.run/openrouter/router/openai/v1/chat/completions", authScheme: "Key", authEnv: "FAL_KEY", model: "google/gemini-4-argon", maxTokensParam: "max_tokens" },
  } as const;
  await mkdir(outDir, { recursive: true });
  for (const label of Object.keys(llms) as (keyof typeof llms)[]) {
    const agent = deploy.agents[label];
    const topics = typeof deploy.topics.heartbeats === "string" ? deploy.topics : (({ heartbeats: _heartbeats, ...withoutHeartbeats }) => withoutHeartbeats)(deploy.topics);
    await writeFile(join(outDir, `agent-${label}.json`), json({ ...shared, topics, agent: label, dataDir: `/var/lib/three-keys/${label}`, keyPath: `/etc/three-keys/keys/${label}/hedera.key`, sepoliaKeyPath: `/etc/three-keys/keys/${label}/sepolia.key`, feeAccountId: agent.feeAccount, heartbeatIntervalSec: 240, ens: { maxWritesPerDay: 150 }, llm: { ...llms[label], maxTokens: 16000, timeoutMs: 120000, llmDailyCapTotal: 300, llmDailyCapPerVisitor: 5 } }));
  }
  await writeFile(join(outDir, "proposer.json"), json({ ...shared, dataDir: "/var/lib/three-keys/proposer", minPitchTinybar: 100_000_000n, dailyCapTinybar: 2_000_000_000n, maxSchedulesPerDay: 100, maxProposalsPerPayerPerDay: 3, extraAllowedPayers: [], visitorSponsorAccountIds: typeof deploy.webSponsor === "string" ? [deploy.webSponsor] : [], maxSchedulesPerHour: 20, llmDailyCapPerVisitor: 5, llmDailyCapTotal: 300, proposerSlippageBps: 100, gas: 300_000n, innerMaxFeeTinybar: 100_000_000n, scheduleLifetimeSec: 540, maxRequestAgeSec: 300 }));
}

if (process.argv[1] !== undefined && process.argv[1].endsWith("configs.ts")) await generateConfigs();
