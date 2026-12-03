import { link, open, readFile, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { checkCommitteeMatchesTreasury, Deliberate, type ClockPort, type MirrorPort, type NameServicePort } from "@three-keys/application";
import { parsePitch, validatePolicyConfig, type Pitch, type PolicyConfig } from "@three-keys/domain";
import { createTestnetAgentClient, EnsNameService, FileCursor, FileDecisionStore, FileOutstanding, HederaScheduleSigner, HederaVerdictTopic, MirrorClient, OpenAiCompatibleLlm, SaucerSwapDex, toScheduledSwapBody, UniswapMarketDesk } from "@three-keys/infrastructure";

type AgentConfig = {
  agent: string; personaPath: string; dataDir: string; keyPath: string; feeAccountId: string;
  treasuryId: string; proposerAccountId: string; parentEnsName: string;
  topics: { proposals: string; verdicts: string };
  mirrorUrl: string; ensRpcUrl: string; ethereumPrimaryRpc: string; ethereumBackupRpc: string;
  llm: { baseUrl: string; authHeaderName: string; authHeaderValue: string; model: string; maxTokens: number; timeoutMs: number; dailyCallCap: number };
  policy: PolicyConfig;
};

export type StartupDeps = { names: NameServicePort; mirror: MirrorPort; clock?: ClockPort; log: (message: string) => void };

function longZeroAddress(accountId: string): string | null {
  const match = /^0\.0\.([0-9]+)$/.exec(accountId);
  if (match === null) return null;
  return `0x${BigInt(match[1]!).toString(16).padStart(40, "0")}`;
}

/** Startup gate deliberately runs before lock, polling, LLM or private-key reads. */
export async function startup(config: Pick<AgentConfig, "policy" | "parentEnsName" | "treasuryId" | "topics">, deps: StartupDeps): Promise<{ ok: boolean; reason?: string }> {
  const errors = validatePolicyConfig(config.policy);
  if (errors.length > 0) { deps.log(`invalid policy config: ${errors.join(", ")}`); return { ok: false, reason: "policy" }; }
  const expectedTreasuryAddress = longZeroAddress(config.treasuryId);
  if (config.treasuryId !== config.policy.treasuryAccountId || expectedTreasuryAddress === null || config.policy.treasuryEvmAddress.toLowerCase() !== expectedTreasuryAddress) {
    deps.log("agent config treasury does not match policy"); return { ok: false, reason: "config" };
  }
  const committee = await deps.names.readCommittee(config.parentEnsName);
  if (committee.treasuryAccountId !== config.treasuryId) { deps.log("ENS committee != Hedera treasury key"); return { ok: false, reason: "committee" }; }
  if (committee.topics.proposals !== config.topics.proposals || committee.topics.verdicts !== config.topics.verdicts) {
    deps.log("ENS topics != agent config topics"); return { ok: false, reason: "topics" };
  }
  const key = await deps.mirror.accountKey(config.treasuryId);
  const checked = checkCommitteeMatchesTreasury(committee.members.map((member) => member.hederaPubkey), key);
  if (!checked.ok) { deps.log("ENS committee != Hedera treasury key"); return { ok: false, reason: "committee" }; }
  deps.log("ENS committee == Hedera treasury key");
  return { ok: true };
}

function parseConfig(raw: string): AgentConfig {
  const config = JSON.parse(raw) as AgentConfig;
  const policy = config.policy as PolicyConfig & Record<string, unknown>;
  for (const field of ["perPitchCapTinybar", "dailyCapTinybar", "maxGas", "maxTxFeeTinybar"] as const) policy[field] = BigInt(policy[field] as unknown as string | number) as never;
  return config;
}
type ProposalEnvelope = { pitchId: string; scheduleId: string; actionCanonical: unknown; bodyHash: string; thesis?: string };
function proposalFromMessage(base64: string): { pitch: Pitch; scheduleId: string; envelopeBodyHash: string } | null {
  try {
    const envelope = JSON.parse(Buffer.from(base64, "base64").toString("utf8")) as ProposalEnvelope;
    const action = typeof envelope.actionCanonical === "string" ? JSON.parse(envelope.actionCanonical) : envelope.actionCanonical;
    const pitch = parsePitch({ pitchId: envelope.pitchId, action, thesis: envelope.thesis ?? "proposal thesis unavailable" });
    if ("error" in pitch || typeof envelope.scheduleId !== "string" || typeof envelope.bodyHash !== "string") return null;
    return { pitch, scheduleId: envelope.scheduleId, envelopeBodyHash: envelope.bodyHash };
  } catch { return null; }
}

export type LockProcess = { pid: number; kill(pid: number, signal: 0): void };

function isDeadPid(pid: number, processControl: LockProcess): boolean {
  try { processControl.kill(pid, 0); return false; }
  catch (error: unknown) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

const LOCK_EXISTS = "agent worker lock already exists";

/**
 * Removes a stale lock atomically: the lock is renamed away first and its content re-read from the renamed file.
 * If another worker replaced the lock between our read and the rename, the renamed file holds a different pid:
 * it is linked back (fails if a newer lock already exists) and we refuse. Two workers can never both proceed.
 */
export async function takeOverStaleLock(path: string, stalePidText: string): Promise<void> {
  const aside = `${path}.stale-${randomUUID()}`;
  try { await rename(path, aside); } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(LOCK_EXISTS); // someone else took it over first
    throw error;
  }
  const moved = (await readFile(aside, "utf8")).trim();
  if (moved !== stalePidText) {
    await link(aside, path).catch(() => {});
    await unlink(aside);
    throw new Error(LOCK_EXISTS);
  }
  await unlink(aside);
}

export async function acquireLock(dataDir: string, log: (message: string) => void, processControl: LockProcess = process): Promise<string> {
  const path = `${dataDir}/worker.lock`;
  let existing: string | null = null;
  try { existing = (await readFile(path, "utf8")).trim(); } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (existing !== null) {
    const pid = Number(existing);
    if (!/^[1-9][0-9]*$/.test(existing) || !Number.isSafeInteger(pid) || !isDeadPid(pid, processControl)) throw new Error(LOCK_EXISTS);
    await takeOverStaleLock(path, existing);
    log(`stale agent worker lock from pid ${pid}; taking over`);
  }
  const lock = await open(path, "wx", 0o600).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(LOCK_EXISTS);
    throw error;
  });
  try {
    await lock.writeFile(`${processControl.pid}\n`);
    await lock.sync();
  } finally {
    await lock.close();
  }
  return path;
}

export async function releaseLock(path: string): Promise<void> {
  try { await unlink(path); }
  catch (error: unknown) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

export async function pollLoop(runOnce: () => Promise<void>, sleep: (ms: number) => Promise<void>, shouldContinue: () => boolean = () => true): Promise<void> {
  while (shouldContinue()) {
    await runOnce();
    if (shouldContinue()) await sleep(2_000);
  }
}

async function poll(config: AgentConfig, deliberate: Deliberate, cursor: FileCursor): Promise<void> {
  const sequence = await cursor.get();
  const response = await fetch(`${config.mirrorUrl.replace(/\/$/, "")}/api/v1/topics/${config.topics.proposals}/messages?sequencenumber=gt:${sequence}`);
  if (!response.ok) throw new Error(`proposal topic poll failed: ${response.status}`);
  const body = await response.json() as { messages?: { sequence_number: number; message: string }[] };
  for (const message of body.messages ?? []) {
    const proposal = proposalFromMessage(message.message);
    if (proposal !== null) await deliberate.run(proposal);
    await cursor.set(message.sequence_number);
  }
}

export async function runAgent(configPath: string, log: (message: string) => void = console.log): Promise<void> {
  const config = parseConfig(await readFile(configPath, "utf8"));
  const mirror = new MirrorClient(config.mirrorUrl);
  const names = new EnsNameService(config.ensRpcUrl);
  const gate = await startup(config, { names, mirror, log });
  if (!gate.ok) { process.exitCode = 1; return; }
  const lockPath = await acquireLock(config.dataDir, log);
  const stop = (signal: NodeJS.Signals): void => {
    void releaseLock(lockPath).then(() => process.exit(0)).catch(() => { log(`failed to remove worker lock on ${signal}`); process.exit(1); });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const [persona, keyText] = await Promise.all([readFile(config.personaPath, "utf8"), readFile(config.keyPath, "utf8")]);
  const { client, key } = createTestnetAgentClient(config.feeAccountId, keyText);
  const deliberate = new Deliberate({
    mirror, decoder: { decode: toScheduledSwapBody },
    dex: new SaucerSwapDex(config.mirrorUrl, { routerEvmAddress: config.policy.routerEvmAddress as `0x${string}`, whbarTokenEvmAddress: config.policy.whbarEvmAddress as `0x${string}`, tokenEvmAddress: config.policy.tokenEvmAddress as Record<"USDC" | "SAUCE", `0x${string}`> }),
    market: new UniswapMarketDesk(config.ethereumPrimaryRpc, config.ethereumBackupRpc),
    decisions: new FileDecisionStore(`${config.dataDir}/decisions.json`), outstanding: new FileOutstanding(`${config.dataDir}/outstanding.json`),
    llm: new OpenAiCompatibleLlm({ ...config.llm, counterPath: `${config.dataDir}/llm-counter.json` }),
    verdicts: new HederaVerdictTopic(client, config.topics.verdicts, key), signer: new HederaScheduleSigner(client, config.feeAccountId, key),
    clock: { nowMs: Date.now }, config: config.policy, proposerAccountId: config.proposerAccountId, agent: config.agent, persona,
  });
  const cursor = new FileCursor(`${config.dataDir}/proposal-cursor.json`);
  await pollLoop(
    async () => { await poll(config, deliberate, cursor).catch((error: unknown) => log(`proposal poll failed: ${error instanceof Error ? error.message : "unknown"}`)); },
    (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  );
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const configPath = process.argv[2];
  if (configPath === undefined) { console.error("usage: agent <config.json>"); process.exitCode = 1; }
  else void runAgent(configPath).catch(() => { console.error("agent failed"); process.exitCode = 1; });
}
