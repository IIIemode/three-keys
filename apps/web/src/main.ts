import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CommitteeWatcher, HealthMonitor, MarketWatcher, Onboarding, Relay, RoomIndexer, ServiceError, SlidingWindowLimiter, SponsorAccountCounts } from "@three-keys/application";
import { EnsNameService, FileIpLimitStore, FileVisitorStore, HederaRelayLedger, HederaSponsorLedger, HederaVerdictVerifier, HmacChallenges, keyFileIsSafe, MirrorClient, MirrorError, SdkRelayDecoder, UniswapMarketDesk } from "@three-keys/infrastructure";
import { createApp } from "./app.js";
import { loadProposerFacts, parseConfig, quotaExemptions, requestAgeSec, type WebConfig } from "./config.js";

const root = join(fileURLToPath(new URL("../../..", import.meta.url)));
const clock = { nowMs: Date.now };

/** The log line of a failed cycle: the error name, plus the message only for a MirrorError (status and public mirror body); other errors may carry RPC URLs with keys. */
export function cycleFailure(name: string, cause: unknown): string {
  if (cause instanceof MirrorError) return `[web] ${name} cycle failed: ${cause.name}: ${cause.message.slice(0, 200)}`;
  return `[web] ${name} cycle failed: ${cause instanceof Error ? cause.name : "unknown"}`;
}

/** The log line of one open schedule the room cycle could not refresh; the same redaction as a failed cycle. */
export function roomScheduleFailure(scheduleId: string, cause: unknown): string {
  return cycleFailure(`room schedule ${scheduleId} refresh`, cause);
}

/** Runs a background cycle at a fixed pace, never overlapping itself; a failure is logged and the next cycle still runs. */
export function every(name: string, intervalMs: number, cycle: () => Promise<void>, fastUntil?: () => boolean): void {
  const run = async (): Promise<void> => {
    try { await cycle(); } catch (cause) { console.error(cycleFailure(name, cause)); }
    setTimeout(() => void run(), fastUntil !== undefined && !fastUntil() ? Math.min(intervalMs, 10_000) : intervalMs).unref();
  };
  void run();
}

/** Wiring only: adapters into use cases, use cases into the HTTP app, background loops at fixed pace. */
export async function start(config: WebConfig): Promise<Server> {
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
  const facts = await loadProposerFacts(config.proposerConfigPath, root);
  const exemptProxies = await quotaExemptions(config);
  console.log(`[web] per-IP quota exemptions beyond trusted proxies: ${exemptProxies.length - config.trustedProxies.length}`); // a count only: the addresses stay off the log
  const mirror = new MirrorClient(config.mirrorUrl); const verifier = new HederaVerdictVerifier();

  const watcher = new CommitteeWatcher({ names: [new EnsNameService(config.ensRpcUrl), new EnsNameService(config.ensBackupRpcUrl)], mirror, parentName: config.parentEnsName, nowMs: clock.nowMs });
  const matchedCommittee = () => { const watched = watcher.snapshot(); return watched.matched ? watched.committee : null; };
  const indexer = new RoomIndexer({ mirror, outcomes: mirror, verifier, committee: () => matchedCommittee()?.members ?? null, topics: () => matchedCommittee()?.topics ?? null, treasuryAccountId: () => watcher.snapshot().committee?.treasuryAccountId ?? null, treasuryDebits: (id, nowSec) => mirror.treasuryDebitsLast24h(id, nowSec), nowMs: clock.nowMs, maxRequestAgeSec: requestAgeSec(config, facts), limits: { ...facts.limits, minPitchTinybar: BigInt(config.pitchMinTinybar), maxPitchTinybar: BigInt(config.pitchMaxTinybar) }, log: (scheduleId, cause) => console.error(roomScheduleFailure(scheduleId, cause)) });
  const health = new HealthMonitor({ mirror, watcher, verifier, nowMs: clock.nowMs, mirrorPolledAt: () => indexer.polledAt(), sponsorAccountId: config.sponsorAccountId, operatorAccountId: config.operatorAccountId, heartbeatMaxAgeSec: config.heartbeatMaxAgeSec, sponsorMinHbar: config.sponsorMinHbar, operatorMinHbar: config.operatorMinHbar, feeAccountMinHbar: config.feeAccountMinHbar, pitchMaxTinybar: BigInt(config.pitchMaxTinybar) });
  const market = new MarketWatcher({ holdings: mirror, market: new UniswapMarketDesk(config.ethereumPrimaryRpc, config.ethereumBackupRpc), treasuryAccountId: () => watcher.snapshot().committee?.treasuryAccountId ?? null, tokens: facts.tokens, maxPegDeviationBps: facts.maxPegDeviationBps, nowMs: clock.nowMs });
  const accounts = new SponsorAccountCounts({ mirror, clock, sponsorAccountId: config.sponsorAccountId });

  const challenges = new HmacChallenges(clock.nowMs); const visitors = new FileVisitorStore(join(config.dataDir, "visitors.json"), join(config.dataDir, "create-attempts.json"));
  const sponsorKey = async (): Promise<string> => { if (!(await keyFileIsSafe(config.sponsorKeyPath))) throw new ServiceError("sponsor key unavailable", 503); return (await readFile(config.sponsorKeyPath, "utf8")).trim(); };
  const onboarding = new Onboarding({ sponsor: new HederaSponsorLedger({ sponsorAccountId: config.sponsorAccountId, loadKey: sponsorKey, initialHbar: config.visitorInitialHbar }), lookup: { sponsoredAccountFor: (publicKey) => mirror.sponsoredAccountFor(publicKey, config.sponsorAccountId), accountCreateResult: (transactionId) => mirror.accountCreateResult(transactionId), mirrorLatestSec: () => mirror.latestTransactionTimestamp() }, visitors, ips: new FileIpLimitStore(join(config.dataDir, "ip-counts.json")), counts: accounts, challenges, clock, accountsPerHour: config.accountsPerHour, accountsPerDay: config.accountsPerDay, accountsPerIpPerDay: config.accountsPerIpPerDay, powBits: config.powBits, exemptProxies });
  const relay = new Relay({ decoder: new SdkRelayDecoder(), ledger: new HederaRelayLedger(), visitors, perIp: new SlidingWindowLimiter(config.relayPerIpPerHour, 3_600_000), requestsTopic: () => matchedCommittee()?.topics.requests ?? "", pitchMinTinybar: BigInt(config.pitchMinTinybar), pitchMaxTinybar: BigInt(config.pitchMaxTinybar), nowMs: clock.nowMs });

  const app = createApp({ nowMs: clock.nowMs, publicDir: join(root, "apps/web/public"), trustedProxies: config.trustedProxies, powBits: config.powBits, pitchRange: { minTinybar: config.pitchMinTinybar, maxTinybar: config.pitchMaxTinybar }, accountLimits: { perDay: config.accountsPerDay, perHour: config.accountsPerHour, perAddressPerDay: config.accountsPerIpPerDay }, apiLimiter: new SlidingWindowLimiter(120, 60_000), committee: () => watcher.snapshot(), market: () => market.snapshot(), health: () => health.snapshot(), room: () => indexer.snapshot(), pitch: (id) => indexer.pitch(id), accounts: () => accounts.snapshot(), challenges, onboarding, relay });
  const server = createServer((request, response) => void app(request, response));
  server.listen(config.bindPort, config.bindHost);

  // Fixed-pace background reads are the only path to the mirror node and RPCs: handlers never trigger one.
  every("committee", 60_000, () => watcher.tick(), () => watcher.snapshot().matched);
  every("room", 3_000, () => indexer.tick());
  let healthRuns = 0; // the first runs come early so the committee read that precedes them is reflected within seconds
  every("health", 30_000, async () => { healthRuns += 1; await health.tick(); }, () => healthRuns >= 3);
  every("market", 60_000, () => market.tick(), () => market.snapshot().treasury !== null);
  every("accounts", 60_000, () => accounts.refresh());
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = process.argv[2];
  if (path === undefined) { console.error("usage: web <config.json>"); process.exitCode = 1; }
  else readFile(path, "utf8").then(parseConfig).then(start).then((server) => { server.once("listening", () => console.log(`web listening on ${JSON.stringify(server.address())}`)); if (server.listening) console.log(`web listening on ${JSON.stringify(server.address())}`); }).catch((cause) => { console.error(`web failed to start: ${cause instanceof Error ? cause.message : "unknown"}`); process.exitCode = 1; });
}
