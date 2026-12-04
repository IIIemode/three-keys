import { readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkCommitteeMatchesTreasury, emptyProposerJournal, proposalFromMessage, Proposer, type ClockPort, type CommitteeMember, type MirrorPort, type NameServicePort, type ProposerConfig, type ProposerJournalPort } from "@three-keys/application";
import { validatePolicyConfig, type PolicyConfig } from "@three-keys/domain";
import { acquireLock, createTestnetProposerClient, EnsNameService, FileProposerJournal, HederaProposerLedger, HederaVerdictVerifier, MirrorClient, releaseLock, SaucerSwapDex, toScheduledSwapBody, UniswapMarketDesk } from "@three-keys/infrastructure";

export type StartupResult = { ok: true; committee: CommitteeMember[] } | { ok: false; reason: string };
export type StartupDeps = { names: NameServicePort; mirror: MirrorPort; log: (message: string) => void; proposerPublicKey: string; operatorAccountId: string };
function longZeroAddress(id: string): string | null { const match = /^0\.0\.([0-9]+)$/.exec(id); return match === null ? null : `0x${BigInt(match[1]!).toString(16).padStart(40, "0")}`; }
function sameKey(left: string, right: string): boolean { return /^(02|03)[0-9a-f]{64}$/i.test(left) && left.toLowerCase() === right.toLowerCase(); }

export function proposerParametersValid(config: ProposerConfig): boolean {
  return Number.isInteger(config.proposerSlippageBps) && config.proposerSlippageBps >= 0 && config.proposerSlippageBps < config.policy.maxSlippageBps && config.gas <= config.policy.maxGas && config.innerMaxFeeTinybar >= 100_000_000n && config.innerMaxFeeTinybar <= config.policy.maxTxFeeTinybar && config.scheduleLifetimeSec + 30 <= config.policy.maxScheduleLifetimeSec && config.scheduleLifetimeSec + 90 <= config.policy.maxDeadlineWindowSec && config.dailyCapTinybar === config.policy.dailyCapTinybar && config.dailyCapTinybar >= 10n * config.policy.perPitchCapTinybar && config.maxProposalsPerPayerPerDay <= config.llmDailyCapPerVisitor && config.maxSchedulesPerDay <= config.llmDailyCapTotal && typeof config.maxSchedulesPerHour === "number" && Number.isSafeInteger(config.maxSchedulesPerHour) && config.maxSchedulesPerHour >= 1 && Array.isArray(config.visitorSponsorAccountIds) && config.visitorSponsorAccountIds.every((id) => /^0\.0\.[0-9]+$/.test(id));
}

export async function startup(config: ProposerConfig, deps: StartupDeps): Promise<StartupResult> {
  const fail = (reason: string, message: string): StartupResult => { deps.log(message); return { ok: false, reason }; };
  const policyErrors = validatePolicyConfig(config.policy);
  if (policyErrors.length !== 0) return fail("policy", `invalid policy config: ${policyErrors.join(", ")}`);
  const address = longZeroAddress(config.treasuryId);
  if (config.treasuryId !== config.policy.treasuryAccountId || address === null || address.toLowerCase() !== config.policy.treasuryEvmAddress.toLowerCase()) return fail("config", "proposer config treasury does not match policy");
  if (config.proposerAccountId !== deps.operatorAccountId) return fail("config", "proposer account != operator account");
  if (!proposerParametersValid(config)) return fail("parameters", "proposer build parameters violate policy");
  const committee = await deps.names.readCommittee(config.parentEnsName);
  if (committee.treasuryAccountId !== config.treasuryId) return fail("committee", "ENS committee != Hedera treasury key");
  if (committee.topics.requests !== config.topics.requests || committee.topics.proposals !== config.topics.proposals || committee.topics.verdicts !== config.topics.verdicts) return fail("topics", "ENS topics != proposer config topics");
  if (!checkCommitteeMatchesTreasury(committee.members.map((member) => member.hederaPubkey), await deps.mirror.accountKey(config.treasuryId)).ok) return fail("committee", "ENS committee != Hedera treasury key");
  const submitKey = await deps.mirror.topicSubmitKey(config.topics.proposals);
  if (submitKey === null || !sameKey(deps.proposerPublicKey, submitKey)) return fail("topics", "proposals topic submit key != proposer key");
  deps.log("ENS committee == Hedera treasury key"); return { ok: true, committee: committee.members };
}

type RuntimeConfig = ProposerConfig & { dataDir: string; mirrorUrl: string; ensRpcUrl: string; ethereumPrimaryRpc: string; ethereumBackupRpc: string };
function parseConfig(raw: string): RuntimeConfig {
  const config = JSON.parse(raw) as RuntimeConfig & Record<string, unknown>; const policy = config.policy as PolicyConfig & Record<string, unknown>;
  for (const key of ["perPitchCapTinybar", "dailyCapTinybar", "maxGas", "maxTxFeeTinybar"] as const) policy[key] = BigInt(policy[key] as unknown as string) as never;
  for (const key of ["minPitchTinybar", "dailyCapTinybar", "gas", "innerMaxFeeTinybar"] as const) config[key] = BigInt(config[key] as unknown as string) as never;
  for (const key of ["treasuryEvmAddress", "routerEvmAddress", "swapSelector", "whbarEvmAddress"] as const) policy[key] = String(policy[key]).toLowerCase() as never;
  policy.tokenEvmAddress = { USDC: String(policy.tokenEvmAddress.USDC).toLowerCase(), SAUCE: String(policy.tokenEvmAddress.SAUCE).toLowerCase() };
  if (!Array.isArray(config.visitorSponsorAccountIds) || !config.visitorSponsorAccountIds.every((id) => typeof id === "string" && /^0\.0\.[0-9]+$/.test(id))) throw new Error("invalid visitorSponsorAccountIds");
  if (typeof config.maxSchedulesPerHour !== "number" || !Number.isSafeInteger(config.maxSchedulesPerHour) || config.maxSchedulesPerHour < 1) throw new Error("invalid maxSchedulesPerHour");
  return config;
}
export async function initializeJournal(journal: ProposerJournalPort, mirror: MirrorPort, config: ProposerConfig): Promise<void> {
  if (await journal.load() !== null) return;
  const [proposals, verdictHead] = await Promise.all([mirror.topicMessagesAfter(config.topics.proposals, 0), mirror.topicHeadSequence(config.topics.verdicts)]);
  const state = emptyProposerJournal(); state.verdictCursor = verdictHead;
  for (const message of proposals) { const envelope = proposalFromMessage(message.messageBase64); if (envelope !== null) state.requestCursor = Math.max(state.requestCursor, envelope.requestSeq); }
  await journal.save(state);
}

/** One failed tick (mirror 429/5xx) is logged and retried next tick; the proposer's contract is "unreadable throws, next tick retries". */
export async function tickLoop(tick: () => Promise<void>, sleep: (ms: number) => Promise<void>, shouldContinue: () => boolean, log: (message: string) => void): Promise<void> {
  while (shouldContinue()) {
    try { await tick(); } catch (error) { log(`proposer tick failed: ${error instanceof Error ? error.message : "unknown"}`); }
    if (shouldContinue()) await sleep(3_000);
  }
}
export { parseConfig };
export async function runProposer(configPath: string, log: (message: string) => void = console.log): Promise<void> {
  const config = parseConfig(await readFile(configPath, "utf8")); const operatorId = process.env.HEDERA_OPERATOR_ID; const operatorKey = process.env.HEDERA_OPERATOR_KEY;
  if (operatorId === undefined || operatorKey === undefined) { log("proposer operator environment is missing"); process.exit(1); }
  let closeClient: (() => void) | undefined;
  try {
    const { client, key } = createTestnetProposerClient(operatorId, operatorKey); closeClient = () => client.close(); const mirror = new MirrorClient(config.mirrorUrl); const names = new EnsNameService(config.ensRpcUrl);
    const gate = await startup(config, { names, mirror, proposerPublicKey: key.publicKey.toStringRaw(), operatorAccountId: operatorId, log });
    if (!gate.ok) { client.close(); process.exit(1); }
    const journal = new FileProposerJournal(`${config.dataDir}/proposer-journal.json`); await initializeJournal(journal, mirror, config);
    const lock = await acquireLock(config.dataDir, log); const stop = (signal: NodeJS.Signals): void => { void releaseLock(lock).then(() => process.exit(0)).catch(() => { log(`failed to remove proposer lock on ${signal}`); process.exit(1); }); };
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
    const routerId = `0.0.${BigInt(config.policy.routerEvmAddress)}`;
    const proposer = new Proposer(config, { mirror, dex: new SaucerSwapDex(config.mirrorUrl, { routerEvmAddress: config.policy.routerEvmAddress as `0x${string}`, whbarTokenEvmAddress: config.policy.whbarEvmAddress as `0x${string}`, tokenEvmAddress: config.policy.tokenEvmAddress as Record<"USDC" | "SAUCE", `0x${string}`> }), market: new UniswapMarketDesk(config.ethereumPrimaryRpc, config.ethereumBackupRpc), decoder: { decode: toScheduledSwapBody }, journal, ledger: new HederaProposerLedger(client, operatorId, key, routerId, config.topics.proposals), verifier: new HederaVerdictVerifier(), committee: gate.committee, clock: { nowMs: Date.now } satisfies ClockPort, log });
    await tickLoop(() => proposer.tick(), (ms) => new Promise((resolve) => setTimeout(resolve, ms)), () => true, log);
  } catch (error) {
    log(error instanceof Error ? error.message : "proposer failed");
    try { closeClient?.(); } catch { /* process termination is still required */ }
    process.exit(1);
  }
}
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) { const configPath = process.argv[2]; if (configPath === undefined) { console.error("usage: proposer <config.json>"); process.exit(1); } else void runProposer(configPath).catch((error: unknown) => { console.error(error instanceof Error ? error.message : "proposer failed"); process.exit(1); }); }
