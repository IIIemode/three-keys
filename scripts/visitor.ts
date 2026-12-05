import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { buildPitch as buildDomainPitch, canonicalVerdictPayload, parseVerdictEnvelope } from "@three-keys/domain";
import { createTestnetProposerClient, HederaVerdictVerifier, keyFileIsSafe, MirrorClient, unsafeEnvFile } from "@three-keys/infrastructure";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "packages/infrastructure/package.json"));
const sdk = require("@hiero-ledger/sdk") as typeof import("@hiero-ledger/sdk");
const deploy = JSON.parse(await readFile(join(root, "deploy/testnet.json"), "utf8")) as { operator: string; topics: { requests: string; proposals: string; verdicts: string }; agents: Record<string, { hederaPubkey: string }> };
const visitorDir = join(homedir(), ".config", "three-keys", "visitors");
const mirror = new MirrorClient("https://testnet.mirrornode.hedera.com");

function dirname(path: string): string { return path.slice(0, Math.max(path.lastIndexOf("/"), 0)) || "."; }
function visitorPath(name: string): string { if (!/^[a-z0-9-]{1,48}$/.test(name)) throw new Error("visitor name must be lowercase letters, digits or hyphens"); return join(visitorDir, `${name}.key`); }
function hashscan(id: string): string { return `https://hashscan.io/testnet/account/${id}`; }
export function buildPitch(_name: string, target: "USDC" | "SAUCE", hbar: string, thesis: string): { pitchId: string; action: { kind: "swap"; to: "USDC" | "SAUCE"; amountTinybar: string }; thesis: string } {
  return buildDomainPitch(target, hbar, thesis, `pitch-${crypto.randomUUID().replace(/-/g, "")}`);
}
async function loadVisitor(name: string): Promise<{ accountId: string; key: import("@hiero-ledger/sdk").PrivateKey }> {
  if (!(await keyFileIsSafe(visitorPath(name)))) throw new Error("visitor key file must be a regular file owned by this user with mode 600");
  const [accountId, text] = (await readFile(visitorPath(name), "utf8")).trim().split("\n");
  if (accountId === undefined || text === undefined || !/^0\.0\.\d+$/.test(accountId)) throw new Error("visitor key file is malformed");
  return { accountId, key: sdk.PrivateKey.fromStringECDSA(text) };
}
async function create(name: string): Promise<void> {
  const file = visitorPath(name); if (existsSync(file)) throw new Error("visitor key file already exists");
  const operatorEnvFile = join(homedir(), ".config", "ethglobal", "hedera.env");
  if (!(await keyFileIsSafe(operatorEnvFile))) throw new Error("operator env file must be a regular file owned by this user with mode 600");
  const unsafeEnv = await unsafeEnvFile(process.execArgv); // the key may come from any --env-file, not only the documented one
  if (unsafeEnv !== null) throw new Error(`${unsafeEnv} must be a regular file owned by this user with mode 600`);
  const operatorId = process.env.HEDERA_ACCOUNT_ID; const operatorKey = process.env.HEDERA_PRIVATE_KEY;
  if (operatorId === undefined || operatorKey === undefined) throw new Error("Hedera operator environment is missing");
  await mkdir(visitorDir, { recursive: true, mode: 0o700 });
  const { client } = createTestnetProposerClient(operatorId, operatorKey);
  const key = sdk.PrivateKey.generateECDSA();
  const receipt = await (await new sdk.AccountCreateTransaction().setKey(key.publicKey).setInitialBalance(sdk.Hbar.fromTinybars(300_000_000)).setAccountMemo("three-keys visitor").execute(client)).getReceipt(client);
  if (receipt.accountId === null) throw new Error("visitor account creation returned no account id");
  try { await writeFile(file, `${receipt.accountId.toString()}\n${key.toStringRaw()}\n`, { mode: 0o600, flag: "wx" }); await chmod(file, 0o600); }
  catch (error) { throw new Error(`visitor key file could not be written: ${error instanceof Error ? error.message : "unknown"}`); }
  console.log(receipt.accountId.toString()); console.log(hashscan(receipt.accountId.toString())); client.close();
}
async function submit(name: string, target: "USDC" | "SAUCE", hbar: string, thesis: string): Promise<void> {
  const visitor = await loadVisitor(name); const pitch = buildPitch(name, target, hbar, thesis);
  const client = sdk.Client.forTestnet().setOperator(visitor.accountId, visitor.key);
  const tx = await new sdk.TopicMessageSubmitTransaction().setTopicId(deploy.topics.requests).setMessage(JSON.stringify(pitch)).freezeWith(client);
  await tx.sign(visitor.key); const response = await tx.execute(client); const receipt = await response.getReceipt(client);
  if (receipt.status.toString() !== "SUCCESS") throw new Error(`request topic receipt ${receipt.status.toString()}`);
  console.log(`pitchId ${pitch.pitchId}`); console.log(`sequence ${receipt.topicSequenceNumber?.toString() ?? "unknown"}`); console.log(`transactionId ${response.transactionId.toString()}`); client.close();
}
export type WatchState = "pending" | "executed" | "rejected" | "expired";
export function watchState(schedule: { executedTimestamp: string | null; deleted: boolean; expirationSec: bigint | null }, nowSec: bigint): WatchState {
  if (schedule.executedTimestamp !== null) return "executed";
  if (schedule.deleted) return "rejected";
  return schedule.expirationSec !== null && schedule.expirationSec < nowSec ? "expired" : "pending";
}
export async function executedResult(mirror: Pick<MirrorClient, "scheduledInnerResultAt">, schedule: { executedTimestamp: string | null }): Promise<string | null> {
  return schedule.executedTimestamp === null ? null : mirror.scheduledInnerResultAt(schedule.executedTimestamp);
}
type WatchDeps = {
  mirror: Pick<MirrorClient, "topicMessagesAfter" | "topicHeadSequence" | "getSchedule" | "scheduledInnerResultAt">;
  topics: typeof deploy.topics;
  /** The verdicts topic accepts any one of the three agent keys: a verdict counts only under the key of the agent it names. */
  verify: (agent: string, payloadJson: string, signatureHex: string) => boolean;
  log: (message: string) => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};
const verifier = new HederaVerdictVerifier();
const productionWatchDeps: WatchDeps = { mirror, topics: deploy.topics, verify: (agent, payloadJson, signatureHex) => { const key = Object.hasOwn(deploy.agents, agent) ? deploy.agents[agent]!.hederaPubkey : undefined; return key !== undefined && verifier.verify(key, payloadJson, signatureHex); }, log: console.log, now: Date.now, sleep: async (ms) => await new Promise((resolve) => setTimeout(resolve, ms)) };

export async function watch(pitchId: string, timeoutSec: number, deps: WatchDeps = productionWatchDeps): Promise<number> {
  const deadline = deps.now() + timeoutSec * 1000; let scheduleId: string | undefined;
  // Incremental cursors: verdicts for this pitch can only follow the watch start.
  // The proposal for a fresh pitch is at most a few messages behind the head; 50 back keeps one bounded first read.
  let proposalCursor = Math.max(0, await deps.mirror.topicHeadSequence(deps.topics.proposals) - 50); let verdictCursor = await deps.mirror.topicHeadSequence(deps.topics.verdicts);
  while (deps.now() < deadline) {
    const proposals = await deps.mirror.topicMessagesAfter(deps.topics.proposals, proposalCursor);
    for (const message of proposals) { proposalCursor = Math.max(proposalCursor, message.sequenceNumber); try { const value = JSON.parse(Buffer.from(message.messageBase64, "base64").toString()) as { pitchId?: string; scheduleId?: string }; if (value.pitchId === pitchId && typeof value.scheduleId === "string") scheduleId = value.scheduleId; } catch { /* untrusted topic data */ } }
    const verdicts = await deps.mirror.topicMessagesAfter(deps.topics.verdicts, verdictCursor);
    for (const message of verdicts) {
      verdictCursor = Math.max(verdictCursor, message.sequenceNumber);
      let parsed;
      try { parsed = parseVerdictEnvelope(JSON.parse(Buffer.from(message.messageBase64, "base64").toString())); } catch { parsed = null; }
      if (parsed === null || parsed.payload.pitchId !== pitchId) continue;
      if (!deps.verify(parsed.payload.agent, canonicalVerdictPayload(parsed.payload), parsed.sig)) { deps.log(`ignored verdict sequence ${message.sequenceNumber}: signature does not match the named agent`); continue; }
      // Reasons are LLM text: escape control characters so a reason cannot forge an output line.
      deps.log(`verdict ${parsed.payload.agent} ${parsed.payload.vote} ${parsed.payload.reasons.map((reason) => JSON.stringify(reason).slice(1, -1)).join(",")}`);
    }
    if (scheduleId !== undefined) { const schedule = await deps.mirror.getSchedule(scheduleId); if (schedule !== null) { const state = watchState(schedule, BigInt(Math.floor(deps.now() / 1000))); deps.log(`schedule ${scheduleId} ${state}`); if (state === "executed") { const result = await executedResult(deps.mirror, schedule); if (result === "SUCCESS") { deps.log("inner result SUCCESS"); return 0; } if (result !== null) { deps.log(`inner result ${result}`); return 3; } } if (state === "rejected" || state === "expired") return 2; } }
    await deps.sleep(2_000);
  }
  return 1;
}
async function main(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (command === "new" && rest.length === 1) return create(rest[0]!);
  if (command === "pitch" && rest.length >= 4 && (rest[1] === "USDC" || rest[1] === "SAUCE")) return submit(rest[0]!, rest[1], rest[2]!, rest.slice(3).join(" "));
  if (command === "watch" && (rest.length === 1 || rest.length === 3 && rest[1] === "--timeout" && /^[1-9]\d*$/.test(rest[2]!))) { process.exitCode = await watch(rest[0]!, rest.length === 3 ? Number(rest[2]) : 600); return; }
  throw new Error("usage: visitor new <name> | pitch <name> <USDC|SAUCE> <hbar> <thesis...> | watch <pitchId> [--timeout 600]");
}
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) void main(process.argv.slice(2)).catch((error) => { console.error(error instanceof Error ? error.message : "visitor failed"); process.exitCode = 1; });
