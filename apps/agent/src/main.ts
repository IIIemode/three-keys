import { lstat, readFile } from "node:fs/promises";
import { buildDeliberateInput, checkCommitteeMatchesTreasury, Deliberate, type ClockPort, type CursorStorePort, type DecisionStorePort, type DexPort, type LlmPort, type MarketDeskPort, type MirrorPort, type NameServicePort, type OutstandingPort, type ScheduleDecoderPort, type SignerPort, type VerdictTopicPort } from "@three-keys/application";
import { validatePolicyConfig, type Pitch, type PolicyConfig } from "@three-keys/domain";
import { acquireLock, createTestnetAgentClient, EnsNameService, FileCursor, FileDecisionStore, FileOutstanding, HederaScheduleSigner, HederaVerdictTopic, MirrorClient, OpenAiCompatibleLlm, releaseLock, SaucerSwapDex, takeOverStaleLock, toScheduledSwapBody, UniswapMarketDesk, type LockProcess } from "@three-keys/infrastructure";

export type AgentConfig = {
  agent: string; dataDir: string; keyPath: string; feeAccountId: string;
  treasuryId: string; proposerAccountId: string; proposerPublicKey: string; parentEnsName: string;
  topics: { requests: string; proposals: string; verdicts: string };
  mirrorUrl: string; ensRpcUrl: string; ethereumPrimaryRpc: string; ethereumBackupRpc: string;
  llm: { baseUrl: string; authHeaderName: string; authHeaderValue: string; model: string; maxTokens: number; timeoutMs: number; llmDailyCapTotal: number; llmDailyCapPerVisitor: number };
  policy: PolicyConfig;
};

export type StartupDeps = { names: NameServicePort; mirror: MirrorPort; agentPublicKey: string; log: (message: string) => void };
export type StartupResult = { ok: false; reason: string; persona?: undefined } | { ok: true; persona: string; reason?: undefined };
export type AgentAdapters = {
  mirror: () => MirrorPort;
  decoder: () => ScheduleDecoderPort;
  dex: () => DexPort;
  market: () => MarketDeskPort;
  decisions: () => DecisionStorePort;
  outstanding: () => OutstandingPort;
  llm: () => LlmPort;
  verdicts: () => VerdictTopicPort;
  signer: () => SignerPort;
  cursor: () => CursorStorePort;
  clock: () => ClockPort;
};

function longZeroAddress(accountId: string): string | null {
  const match = /^0\.0\.([0-9]+)$/.exec(accountId);
  if (match === null) return null;
  return `0x${BigInt(match[1]!).toString(16).padStart(40, "0")}`;
}

function sameCompressedPublicKey(left: string, right: string): boolean {
  return /^(?:02|03)[0-9a-f]{64}$/i.test(left) && left.toLowerCase() === right.toLowerCase();
}

/** Startup gate deliberately runs before lock, polling or LLM construction. */
export async function startup(config: Pick<AgentConfig, "agent" | "policy" | "parentEnsName" | "treasuryId" | "topics" | "proposerPublicKey">, deps: StartupDeps): Promise<StartupResult> {
  const errors = validatePolicyConfig(config.policy);
  if (errors.length > 0) { deps.log(`invalid policy config: ${errors.join(", ")}`); return { ok: false, reason: "policy" }; }
  const expectedTreasuryAddress = longZeroAddress(config.treasuryId);
  if (config.treasuryId !== config.policy.treasuryAccountId || expectedTreasuryAddress === null || config.policy.treasuryEvmAddress.toLowerCase() !== expectedTreasuryAddress) {
    deps.log("agent config treasury does not match policy"); return { ok: false, reason: "config" };
  }
  const committee = await deps.names.readCommittee(config.parentEnsName);
  if (committee.treasuryAccountId !== config.treasuryId) { deps.log("ENS committee != Hedera treasury key"); return { ok: false, reason: "committee" }; }
  const ownMember = committee.members.filter((member) => member.label === config.agent);
  if (ownMember.length !== 1 || !sameCompressedPublicKey(deps.agentPublicKey, ownMember[0]!.hederaPubkey)) {
    deps.log("agent key != ENS committee member"); return { ok: false, reason: "committee" };
  }
  if (ownMember[0]!.agentContext.trim() === "") {
    deps.log("agent ENS context is empty"); return { ok: false, reason: "context" };
  }
  if (committee.topics.requests !== config.topics.requests || committee.topics.proposals !== config.topics.proposals || committee.topics.verdicts !== config.topics.verdicts) {
    deps.log("ENS topics != agent config topics"); return { ok: false, reason: "topics" };
  }
  const key = await deps.mirror.accountKey(config.treasuryId);
  const checked = checkCommitteeMatchesTreasury(committee.members.map((member) => member.hederaPubkey), key);
  if (!checked.ok) { deps.log("ENS committee != Hedera treasury key"); return { ok: false, reason: "committee" }; }
  const submitKey = await deps.mirror.topicSubmitKey(config.topics.proposals);
  if (submitKey === null || !sameCompressedPublicKey(config.proposerPublicKey, submitKey)) {
    deps.log("proposals topic submit key != proposer key"); return { ok: false, reason: "topics" };
  }
  deps.log("ENS committee == Hedera treasury key");
  return { ok: true, persona: ownMember[0]!.agentContext };
}

function parseConfig(raw: string): AgentConfig {
  const config = JSON.parse(raw) as AgentConfig;
  const policy = config.policy as PolicyConfig & Record<string, unknown>;
  for (const field of ["perPitchCapTinybar", "dailyCapTinybar", "maxGas", "maxTxFeeTinybar"] as const) policy[field] = BigInt(policy[field] as unknown as string | number) as never;
  return config;
}

/** Private agent keys must be a regular file readable only by the worker's OS user. */
export async function keyFileIsSafe(path: string): Promise<boolean> {
  try {
    const stat = await lstat(path);
    return typeof process.geteuid === "function" && stat.isFile() && stat.uid === process.geteuid() && (stat.mode & 0o077) === 0;
  } catch {
    return false;
  }
}
export { acquireLock, releaseLock, takeOverStaleLock, type LockProcess } from "@three-keys/infrastructure";

export async function pollLoop(runOnce: () => Promise<void>, sleep: (ms: number) => Promise<void>, shouldContinue: () => boolean = () => true): Promise<void> {
  while (shouldContinue()) {
    await runOnce();
    if (shouldContinue()) await sleep(2_000);
  }
}

/** The persona system prompt is the agent's own ENS `agent-context` record verified at startup, never a local file. */
export function composeAgent(config: AgentConfig, gate: Extract<StartupResult, { ok: true }>, adapters: AgentAdapters, log: (message: string) => void = () => {}): { deliberate: Deliberate; cursor: CursorStorePort } {
  const mirror = adapters.mirror();
  return {
    deliberate: new Deliberate({
      mirror, decoder: adapters.decoder(), dex: adapters.dex(), market: adapters.market(), decisions: adapters.decisions(),
      outstanding: adapters.outstanding(), llm: adapters.llm(), verdicts: adapters.verdicts(), signer: adapters.signer(), clock: adapters.clock(),
      config: config.policy, proposerAccountId: config.proposerAccountId, agent: config.agent, persona: gate.persona, log,
    }),
    cursor: adapters.cursor(),
  };
}

export async function poll(config: Pick<AgentConfig, "topics">, mirror: Pick<MirrorPort, "topicMessagesAfter" | "topicMessage">, deliberate: { run(input: { pitch: Pitch; scheduleId: string; envelopeBodyHash: string; visitorAccountId: string }): Promise<unknown>; rejectRequest(pitchId: string, scheduleId: string, envelopeBodyHash: string): Promise<void> }, cursor: CursorStorePort, log: (message: string) => void = () => {}): Promise<void> {
  const sequence = await cursor.get();
  const messages = await mirror.topicMessagesAfter(config.topics.proposals, sequence);
  let validated = sequence;
  for (const message of messages) {
    if (message.sequenceNumber <= validated) throw new Error("proposal topic sequence numbers are invalid");
    validated = message.sequenceNumber;
  }
  let prior = sequence;
  for (const message of messages) {
    if (message.sequenceNumber <= prior) throw new Error("proposal topic sequence numbers are invalid");
    const built = await buildDeliberateInput(message, mirror, config.topics.requests);
    if ("skip" in built) log(`skipped proposal sequence ${message.sequenceNumber}: ${built.skip}`);
    else if ("reject" in built) await deliberate.rejectRequest(built.pitchId, built.scheduleId, built.envelopeBodyHash);
    else await deliberate.run(built.input);
    await cursor.set(message.sequenceNumber);
    prior = message.sequenceNumber;
  }
}

export async function runAgent(configPath: string, log: (message: string) => void = console.log): Promise<void> {
  const config = parseConfig(await readFile(configPath, "utf8"));
  if (!await keyFileIsSafe(config.keyPath)) { log("agent key file permissions invalid"); process.exitCode = 1; return; }
  const mirror = new MirrorClient(config.mirrorUrl);
  const names = new EnsNameService(config.ensRpcUrl);
  const keyText = await readFile(config.keyPath, "utf8");
  const { client, key } = createTestnetAgentClient(config.feeAccountId, keyText);
  const gate = await startup(config, { names, mirror, agentPublicKey: key.publicKey.toStringRaw(), log });
  if (!gate.ok) { process.exitCode = 1; return; }
  const lockPath = await acquireLock(config.dataDir, log);
  const stop = (signal: NodeJS.Signals): void => {
    void releaseLock(lockPath).then(() => process.exit(0)).catch(() => { log(`failed to remove worker lock on ${signal}`); process.exit(1); });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const { deliberate, cursor } = composeAgent(config, gate, {
    mirror: () => mirror, decoder: () => ({ decode: toScheduledSwapBody }),
    dex: () => new SaucerSwapDex(config.mirrorUrl, { routerEvmAddress: config.policy.routerEvmAddress as `0x${string}`, whbarTokenEvmAddress: config.policy.whbarEvmAddress as `0x${string}`, tokenEvmAddress: config.policy.tokenEvmAddress as Record<"USDC" | "SAUCE", `0x${string}`> }),
    market: () => new UniswapMarketDesk(config.ethereumPrimaryRpc, config.ethereumBackupRpc),
    decisions: () => new FileDecisionStore(`${config.dataDir}/decisions.json`), outstanding: () => new FileOutstanding(`${config.dataDir}/outstanding.json`),
    llm: () => new OpenAiCompatibleLlm({ ...config.llm, counterPath: `${config.dataDir}/llm-counter.json` }),
    verdicts: () => new HederaVerdictTopic(client, config.topics.verdicts, key), signer: () => new HederaScheduleSigner(client, config.feeAccountId, key),
    cursor: () => new FileCursor(`${config.dataDir}/proposal-cursor.json`), clock: () => ({ nowMs: Date.now }),
  }, log);
  await pollLoop(
    async () => { await poll(config, mirror, deliberate, cursor, log).catch((error: unknown) => log(`proposal poll failed: ${error instanceof Error ? error.message : "unknown"}`)); },
    (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  );
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const configPath = process.argv[2];
  if (configPath === undefined) { console.error("usage: agent <config.json>"); process.exitCode = 1; }
  else void runAgent(configPath).catch(() => { console.error("agent failed"); process.exitCode = 1; });
}
