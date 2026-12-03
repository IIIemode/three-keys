import { link, open, readFile, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { checkCommitteeMatchesTreasury, Deliberate, type ClockPort, type MirrorPort, type NameServicePort } from "@three-keys/application";
import { parsePitch, validatePolicyConfig, type Pitch, type PolicyConfig } from "@three-keys/domain";
import { createTestnetAgentClient, EnsNameService, FileCursor, FileDecisionStore, FileOutstanding, HederaScheduleSigner, HederaVerdictTopic, MirrorClient, OpenAiCompatibleLlm, SaucerSwapDex, toScheduledSwapBody, UniswapMarketDesk } from "@three-keys/infrastructure";

type AgentConfig = {
  agent: string; personaPath: string; dataDir: string; keyPath: string; feeAccountId: string;
  treasuryId: string; proposerAccountId: string; proposerPublicKey: string; parentEnsName: string;
  topics: { requests: string; proposals: string; verdicts: string };
  mirrorUrl: string; ensRpcUrl: string; ethereumPrimaryRpc: string; ethereumBackupRpc: string;
  llm: { baseUrl: string; authHeaderName: string; authHeaderValue: string; model: string; maxTokens: number; timeoutMs: number; llmDailyCapTotal: number; llmDailyCapPerVisitor: number };
  policy: PolicyConfig;
};

export type StartupDeps = { names: NameServicePort; mirror: MirrorPort; agentPublicKey: string; log: (message: string) => void };

function longZeroAddress(accountId: string): string | null {
  const match = /^0\.0\.([0-9]+)$/.exec(accountId);
  if (match === null) return null;
  return `0x${BigInt(match[1]!).toString(16).padStart(40, "0")}`;
}

function sameCompressedPublicKey(left: string, right: string): boolean {
  return /^(?:02|03)[0-9a-f]{64}$/i.test(left) && left.toLowerCase() === right.toLowerCase();
}

/** Startup gate deliberately runs before lock, polling or LLM construction. */
export async function startup(config: Pick<AgentConfig, "agent" | "policy" | "parentEnsName" | "treasuryId" | "topics" | "proposerPublicKey">, deps: StartupDeps): Promise<{ ok: boolean; reason?: string }> {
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
  return { ok: true };
}

function parseConfig(raw: string): AgentConfig {
  const config = JSON.parse(raw) as AgentConfig;
  const policy = config.policy as PolicyConfig & Record<string, unknown>;
  for (const field of ["perPitchCapTinybar", "dailyCapTinybar", "maxGas", "maxTxFeeTinybar"] as const) policy[field] = BigInt(policy[field] as unknown as string | number) as never;
  return config;
}
type ProposalEnvelope = { v: 1; pitchId: string; scheduleId: string; bodyHash: string; requestSeq: number };
function proposalFromMessage(base64: string): ProposalEnvelope | null {
  try {
    const envelope = JSON.parse(Buffer.from(base64, "base64").toString("utf8")) as ProposalEnvelope;
    if (envelope.v !== 1 || typeof envelope.pitchId !== "string" || typeof envelope.scheduleId !== "string" || typeof envelope.bodyHash !== "string" || !Number.isSafeInteger(envelope.requestSeq) || envelope.requestSeq < 1) return null;
    return envelope;
  } catch { return null; }
}

function requestPitch(value: unknown, pitchId: string): { pitch: Pitch; visitorAccountId: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const message = value as { message?: unknown; payer_account_id?: unknown; chunk_info?: unknown };
  const chunk = message.chunk_info;
  if (typeof message.message !== "string" || typeof message.payer_account_id !== "string" || message.payer_account_id === "" || (chunk !== undefined && (typeof chunk !== "object" || chunk === null || !Number.isSafeInteger((chunk as { total?: unknown }).total) || (chunk as { total: number }).total < 1 || (chunk as { total: number }).total > 1))) return null;
  try {
    const pitch = parsePitch(JSON.parse(Buffer.from(message.message, "base64").toString("utf8")));
    return "error" in pitch || pitch.pitchId !== pitchId ? null : { pitch, visitorAccountId: message.payer_account_id };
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

const TOPIC_PAGE_LIMIT = 20;
const TOPIC_TIMEOUT_MS = 10_000;

function topicUrl(config: Pick<AgentConfig, "mirrorUrl">, path: string): string {
  return new URL(path, `${config.mirrorUrl.replace(/\/$/, "")}/`).toString();
}

async function topicJson(request: typeof fetch, url: string, timeoutMs: number): Promise<{ response: Response; body: unknown }> {
  const response = await request(url, { signal: AbortSignal.timeout(timeoutMs) });
  const body: unknown = await response.json();
  return { response, body };
}

export async function poll(config: Pick<AgentConfig, "mirrorUrl" | "topics">, deliberate: { run(input: { pitch: Pitch; scheduleId: string; envelopeBodyHash: string; visitorAccountId: string }): Promise<unknown> }, cursor: FileCursor, request: typeof fetch = fetch, log: (message: string) => void = () => {}, timeoutMs = TOPIC_TIMEOUT_MS): Promise<void> {
  const sequence = await cursor.get();
  let next: string | null = `/api/v1/topics/${encodeURIComponent(config.topics.proposals)}/messages?sequencenumber=gt:${sequence}&order=asc&limit=25`;
  let prior = sequence;
  let page = 0;
  while (next !== null) {
    if (++page > TOPIC_PAGE_LIMIT) throw new Error(`proposal topic pagination exceeded ${TOPIC_PAGE_LIMIT} pages`);
    const { response, body } = await topicJson(request, topicUrl(config, next), timeoutMs);
    if (!response.ok) throw new Error(`proposal topic poll failed: ${response.status}`);
    if (typeof body !== "object" || body === null || !Array.isArray((body as { messages?: unknown }).messages)) throw new Error("proposal topic messages is not an array");
    let pagePrevious = prior;
    for (const message of (body as { messages: unknown[] }).messages) {
      if (typeof message !== "object" || message === null || !Number.isSafeInteger((message as { sequence_number?: unknown }).sequence_number) || (message as { sequence_number: number }).sequence_number <= pagePrevious) throw new Error("proposal topic sequence numbers are invalid");
      pagePrevious = (message as { sequence_number: number }).sequence_number;
    }
    for (const message of (body as { messages: unknown[] }).messages) {
      if (typeof message !== "object" || message === null || !Number.isSafeInteger((message as { sequence_number?: unknown }).sequence_number) || (message as { sequence_number: number }).sequence_number <= prior) throw new Error("proposal topic sequence numbers are invalid");
      const sequenceNumber = (message as { sequence_number: number }).sequence_number;
      const encoded = (message as { message?: unknown }).message;
      const proposal = typeof encoded === "string" ? proposalFromMessage(encoded) : null;
      let input: { pitch: Pitch; scheduleId: string; envelopeBodyHash: string; visitorAccountId: string } | null = null;
      let skipped = "invalid envelope";
      if (proposal !== null) {
        const requestMessage = await topicJson(request, topicUrl(config, `/api/v1/topics/${encodeURIComponent(config.topics.requests)}/messages/${proposal.requestSeq}`), timeoutMs);
        if (requestMessage.response.status === 404) skipped = "request missing";
        else if (!requestMessage.response.ok) throw new Error(`request topic read failed: ${requestMessage.response.status}`);
        else {
          const resolved = requestPitch(requestMessage.body, proposal.pitchId);
          if (resolved === null) skipped = "request is invalid";
          else input = { pitch: resolved.pitch, scheduleId: proposal.scheduleId, envelopeBodyHash: proposal.bodyHash, visitorAccountId: resolved.visitorAccountId };
        }
      }
      if (input === null) log(`skipped proposal sequence ${sequenceNumber}: ${skipped}`);
      else await deliberate.run(input);
      await cursor.set(sequenceNumber);
      prior = sequenceNumber;
    }
    const links = typeof body === "object" && body !== null ? (body as { links?: { next?: unknown } }).links : undefined;
    next = typeof links?.next === "string" ? links.next : null;
  }
}

export async function runAgent(configPath: string, log: (message: string) => void = console.log): Promise<void> {
  const config = parseConfig(await readFile(configPath, "utf8"));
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
  const persona = await readFile(config.personaPath, "utf8");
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
