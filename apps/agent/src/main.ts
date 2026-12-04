import { lstat, readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildDeliberateInput, checkCommitteeMatchesTreasury, Deliberate, type ClockPort, type CursorStorePort, type DecisionStorePort, type DexPort, type HeartbeatTopicPort, type LlmPort, type MarketDeskPort, type MirrorPort, type NameServicePort, type OutstandingPort, type ScheduleDecoderPort, type SignerPort, type VerdictTopicPort, type VerdictVerifierPort, type CommitteeMember, TopicVerdictHistory } from "@three-keys/application";
import { validatePolicyConfig, type Pitch, type PolicyConfig } from "@three-keys/domain";
import { acquireLock, createTestnetAgentClient, EnsLastVerdictWriter, EnsNameService, FileCursor, FileDecisionStore, FileOutstanding, HederaHeartbeatTopic, HederaScheduleSigner, HederaVerdictTopic, HederaVerdictVerifier, MirrorClient, OpenAiCompatibleLlm, releaseLock, SaucerSwapDex, takeOverStaleLock, toScheduledSwapBody, UniswapMarketDesk, type LockProcess } from "@three-keys/infrastructure";
import { EnsVerdictTopic } from "./ensVerdictQueue.js";

export type AgentConfig = {
  agent: string; dataDir: string; keyPath: string; sepoliaKeyPath: string; feeAccountId: string;
  treasuryId: string; proposerAccountId: string; proposerPublicKey: string; parentEnsName: string;
  topics: { requests: string; proposals: string; verdicts: string; heartbeats?: string };
  heartbeatIntervalSec?: number;
  mirrorUrl: string; ensRpcUrl: string; ethereumPrimaryRpc: string; ethereumBackupRpc: string;
  llm: { baseUrl: string; authEnv: string; authScheme: "Bearer" | "Key"; model: string; maxTokens: number; maxTokensParam: "max_tokens" | "max_completion_tokens"; timeoutMs: number; llmDailyCapTotal: number; llmDailyCapPerVisitor: number };
  ens: { maxWritesPerDay?: number }; policy: PolicyConfig;
};

export type StartupDeps = { names: NameServicePort; mirror: MirrorPort; agentPublicKey: string; log: (message: string) => void };
export type StartupResult = { ok: false; reason: string; persona?: undefined } | { ok: true; persona: string; members: Pick<CommitteeMember, "label" | "hederaPubkey">[]; reason?: undefined };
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
  verifier: () => VerdictVerifierPort;
  cursor: () => CursorStorePort;
  clock: () => ClockPort;
};

type ResolvableEnsWriter = { write(value: string): Promise<void>; resolve(): Promise<void> };
type EnsWriterFactory = (agent: string, parentEnsName: string, keyText: string, rpcUrl: string) => ResolvableEnsWriter;

/** ENS is an optional post-verdict mirror, resolved exactly once during startup. */
export async function createEnsWriter(config: Pick<AgentConfig, "agent" | "parentEnsName" | "ensRpcUrl">, keyText: string, log: (message: string) => void = () => {}, factory: EnsWriterFactory = (agent, parentEnsName, key, rpcUrl) => new EnsLastVerdictWriter(agent, parentEnsName, key, rpcUrl)): Promise<ResolvableEnsWriter | null> {
  try {
    const writer = factory(config.agent, config.parentEnsName, keyText, config.ensRpcUrl);
    await writer.resolve();
    return writer;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const kind = /key.*malformed/i.test(message) ? "key malformed" : /resolver.*missing/i.test(message) ? "resolver missing" : "rpc";
    log(`ENS last-verdict disabled: ${kind}`);
    return null;
  }
}

function longZeroAddress(accountId: string): string | null {
  const match = /^0\.0\.([0-9]+)$/.exec(accountId);
  if (match === null) return null;
  return `0x${BigInt(match[1]!).toString(16).padStart(40, "0")}`;
}

function sameCompressedPublicKey(left: string, right: string): boolean {
  return /^(?:02|03)[0-9a-f]{64}$/i.test(left) && left.toLowerCase() === right.toLowerCase();
}

/** Startup gate deliberately runs before lock, polling or LLM construction. */
export async function startup(config: Pick<AgentConfig, "agent" | "policy" | "parentEnsName" | "treasuryId" | "topics" | "proposerPublicKey"> & { llm?: Pick<AgentConfig["llm"], "model"> }, deps: StartupDeps): Promise<StartupResult> {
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
  if (config.llm !== undefined && config.llm.model !== ownMember[0]!.model) {
    deps.log("agent config model != ENS model"); return { ok: false, reason: "config" };
  }
  if (committee.topics.requests !== config.topics.requests || committee.topics.proposals !== config.topics.proposals || committee.topics.verdicts !== config.topics.verdicts) {
    deps.log("ENS topics != agent config topics"); return { ok: false, reason: "topics" };
  }
  if (config.topics.heartbeats !== undefined && committee.topics.heartbeats !== config.topics.heartbeats) {
    deps.log("ENS hcs-heartbeats != agent config heartbeats topic"); return { ok: false, reason: "topics" };
  }
  const key = await deps.mirror.accountKey(config.treasuryId);
  const checked = checkCommitteeMatchesTreasury(committee.members.map((member) => member.hederaPubkey), key);
  if (!checked.ok) { deps.log("ENS committee != Hedera treasury key"); return { ok: false, reason: "committee" }; }
  const submitKey = await deps.mirror.topicSubmitKey(config.topics.proposals);
  if (submitKey === null || !sameCompressedPublicKey(config.proposerPublicKey, submitKey)) {
    deps.log("proposals topic submit key != proposer key"); return { ok: false, reason: "topics" };
  }
  deps.log("ENS committee == Hedera treasury key");
  return { ok: true, persona: ownMember[0]!.agentContext, members: committee.members.map((member) => ({ label: member.label, hederaPubkey: member.hederaPubkey })) };
}

export function parseConfig(raw: string): AgentConfig {
  const config = JSON.parse(raw) as AgentConfig;
  if (typeof config.topics?.heartbeats !== "string" || !/^0\.0\.[0-9]+$/.test(config.topics.heartbeats)) throw new Error("invalid topics.heartbeats");
  if (config.heartbeatIntervalSec === undefined) config.heartbeatIntervalSec = 240;
  if (!Number.isSafeInteger(config.heartbeatIntervalSec) || config.heartbeatIntervalSec < 60 || config.heartbeatIntervalSec > 3600) throw new Error("invalid heartbeatIntervalSec");
  const llm = config.llm as unknown as Record<string, unknown>;
  const llmKeys = ["baseUrl", "authEnv", "authScheme", "model", "maxTokens", "maxTokensParam", "timeoutMs", "llmDailyCapTotal", "llmDailyCapPerVisitor"];
  const badLlm = Object.keys(llm).find((field) => !llmKeys.includes(field));
  if (badLlm !== undefined) throw new Error(`invalid llm field ${badLlm}`);
  if (!/^[A-Z][A-Z0-9_]*$/.test(config.llm.authEnv)) throw new Error("invalid llm authEnv");
  if (config.llm.authScheme !== "Bearer" && config.llm.authScheme !== "Key") throw new Error("invalid llm authScheme");
  if (config.llm.maxTokensParam !== "max_tokens" && config.llm.maxTokensParam !== "max_completion_tokens") throw new Error("invalid llm maxTokensParam");
  const ens = config.ens as unknown as Record<string, unknown>;
  const badEns = Object.keys(ens).find((field) => field !== "maxWritesPerDay");
  if (badEns !== undefined) throw new Error(`invalid ens field ${badEns}`);
  const maxWritesPerDay = ens.maxWritesPerDay;
  if (maxWritesPerDay !== undefined && (typeof maxWritesPerDay !== "number" || !Number.isSafeInteger(maxWritesPerDay) || maxWritesPerDay < 0)) throw new Error("invalid ens maxWritesPerDay");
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

/** One failed tick (mirror 429/5xx, RPC timeout) is logged and retried on the next tick; it never ends the worker. */
export async function pollLoop(runOnce: () => Promise<void>, sleep: (ms: number) => Promise<void>, shouldContinue: () => boolean, log: (message: string) => void, heartbeat: HeartbeatTopicPort | null, clock: ClockPort = { nowMs: Date.now }, heartbeatIntervalSec = 240): Promise<void> {
  let lastHeartbeatMs: number | undefined;
  let heartbeatInFlight = false;
  while (shouldContinue()) {
    try {
      await runOnce();
      const nowMs = clock.nowMs();
      if (heartbeat !== null && !heartbeatInFlight && (lastHeartbeatMs === undefined || nowMs - lastHeartbeatMs >= heartbeatIntervalSec * 1_000)) {
        // The interval counts from the attempt: a failing publish (empty fee account, HCS outage) retries once per interval, not every tick.
        heartbeatInFlight = true; lastHeartbeatMs = nowMs;
        void heartbeat.beat().catch((error: unknown) => log(`heartbeat failed: ${error instanceof Error ? error.message : "unknown"}`)).finally(() => { heartbeatInFlight = false; });
      }
    } catch (error) { log(`proposal poll failed: ${error instanceof Error ? error.message : "unknown"}`); }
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
      // Members come from the startup gate, which already matched them against the treasury key on Hedera.
      verdictHistory: new TopicVerdictHistory({ mirror, verifier: adapters.verifier(), members: gate.members, topicId: config.topics.verdicts }),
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
  let config: AgentConfig;
  try { config = parseConfig(await readFile(configPath, "utf8")); } catch (error) { log(error instanceof Error ? error.message : "agent config invalid"); process.exit(1); }
  if (!await keyFileIsSafe(config.keyPath) || !await keyFileIsSafe(config.sepoliaKeyPath)) { log("agent key file permissions invalid"); process.exit(1); }
  const authValue = process.env[config.llm.authEnv];
  if (authValue === undefined || authValue.trim() === "") { log(`LLM key environment variable ${config.llm.authEnv} is missing`); process.exit(1); }
  let closeClient: (() => void) | undefined;
  try {
    const mirror = new MirrorClient(config.mirrorUrl);
    const names = new EnsNameService(config.ensRpcUrl);
    const keyText = await readFile(config.keyPath, "utf8");
    const { client, key } = createTestnetAgentClient(config.feeAccountId, keyText);
    closeClient = () => client.close();
    const gate = await startup(config, { names, mirror, agentPublicKey: key.publicKey.toStringRaw(), log });
    if (!gate.ok) { client.close(); process.exit(1); }
    const ensWriter = await createEnsWriter(config, await readFile(config.sepoliaKeyPath, "utf8"), log);
    const lockPath = await acquireLock(config.dataDir, log);
    const stop = (signal: NodeJS.Signals): void => {
      void releaseLock(lockPath).then(() => process.exit(0)).catch(() => { log(`failed to remove worker lock on ${signal}`); process.exit(1); });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    const clock = { nowMs: Date.now };
    const heartbeat = new HederaHeartbeatTopic(client, config.topics.heartbeats!, key, config.agent, clock);
    const { deliberate, cursor } = composeAgent(config, gate, {
      mirror: () => mirror, decoder: () => ({ decode: toScheduledSwapBody }),
      dex: () => new SaucerSwapDex(config.mirrorUrl, { routerEvmAddress: config.policy.routerEvmAddress as `0x${string}`, whbarTokenEvmAddress: config.policy.whbarEvmAddress as `0x${string}`, tokenEvmAddress: config.policy.tokenEvmAddress as Record<"USDC" | "SAUCE", `0x${string}`> }),
      market: () => new UniswapMarketDesk(config.ethereumPrimaryRpc, config.ethereumBackupRpc),
      decisions: () => new FileDecisionStore(`${config.dataDir}/decisions.json`), outstanding: () => new FileOutstanding(`${config.dataDir}/outstanding.json`),
      llm: () => new OpenAiCompatibleLlm({ ...config.llm, counterPath: `${config.dataDir}/llm-counter.json` }, authValue, fetch, () => new Date(), log),
      verdicts: () => new EnsVerdictTopic(new HederaVerdictTopic(client, config.topics.verdicts, key), ensWriter, config.ens.maxWritesPerDay ?? 150, log), signer: () => new HederaScheduleSigner(client, config.feeAccountId, key), verifier: () => new HederaVerdictVerifier(),
      cursor: () => new FileCursor(`${config.dataDir}/proposal-cursor.json`), clock: () => clock,
    }, log);
    await pollLoop(
      () => poll(config, mirror, deliberate, cursor, log),
      (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      () => true,
      log, heartbeat, clock, config.heartbeatIntervalSec,
    );
  } catch (error) {
    log(error instanceof Error ? error.message : "agent failed");
    try { closeClient?.(); } catch { /* process termination is still required */ }
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const configPath = process.argv[2];
  const probe = process.argv[3] === "--probe-llm";
  if (configPath === undefined || (process.argv[3] !== undefined && !probe)) { console.error("usage: agent <config.json> [--probe-llm]"); process.exit(1); }
  else if (probe) void (async () => {
    try { const config = parseConfig(await readFile(configPath, "utf8")); const value = process.env[config.llm.authEnv]; if (value === undefined || value.trim() === "") throw new Error(`LLM key environment variable ${config.llm.authEnv} is missing`); const llm = new OpenAiCompatibleLlm({ ...config.llm, counterPath: `${config.dataDir}/llm-counter.json` }, value, fetch, () => new Date(), console.error); const response = await llm.complete({ system: "Reply with one short sentence.", user: "probe", visitorId: "llm-probe" }); if (response === null) throw new Error("llm probe failed"); console.log(`llm probe ok (${response.length} chars)`); } catch (error) { console.error(error instanceof Error ? error.message : "llm probe failed"); process.exitCode = 1; }
  })();
  else void runAgent(configPath).catch((error: unknown) => { console.error(error instanceof Error ? error.message : "agent failed"); process.exit(1); });
}
