// Part H of the setup: agent fee accounts and the three HCS topics on Hedera testnet. Idempotent.
//
//   node --env-file="$HOME/.config/ethglobal/hedera.env" scripts/setup/hedera.ts
//
// Needs HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY (the operator = proposer) in the environment.
// Never opens an agent Hedera key: an AccountCreate with a public key needs no signature of that key.
// Creates only what deploy/testnet.json does not list yet and writes the file after each creation.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { keyFileIsSafe, unsafeEnvFile } from "../../packages/infrastructure/src/store/keyFile.ts";
import { webSponsorKeyPlan } from "./webSponsorKey.ts";
import { DEPLOY_FILE, decodeMirrorKey, loadDeploy, mirror, mirrorTxId, pollMirror, S1_STATE_FILE, saveDeploy, sdk, sleep, type Json } from "./lib.ts";

const { AccountCreateTransaction, AccountId, Client, Hbar, KeyList, PrivateKey, PublicKey, Status, TopicCreateTransaction, TransactionId, TransferTransaction } = sdk;

const TREASURY = "0.0.11716692";
const OPERATOR = "0.0.11597533";
const FEE_ACCOUNT_HBAR = 5;
const AGENTS = [
  { label: "claude", slot: "A" },
  { label: "gpt", slot: "B" },
  { label: "gemini", slot: "C" },
] as const;
const TOPICS = ["requests", "proposals", "verdicts", "heartbeats"] as const;
const command = process.argv[2] ?? "all";
if (!["all", "heartbeats-topic", "web-sponsor", "topup-fees"].includes(command)) fail("usage: hedera.ts [heartbeats-topic|web-sponsor [--hbar N]|topup-fees [--to N]]");
function optionNumber(name: string, fallback: number): number {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = Number(process.argv[index + 1]);
  if (!Number.isFinite(value) || value <= 0) fail(`invalid ${name}`);
  return value;
}
/** A transaction cannot reach consensus after validStart + 120 s; the extra minutes cover mirror lag. */
const NEVER_EXECUTED_AFTER_MS = 300_000;

function fail(message: string): never {
  console.error(`STOP: ${message}`);
  process.exit(1);
}

function parseOperatorKey(raw: string): Json {
  const text = raw.trim().replace(/^0x/i, "");
  return /^[0-9a-fA-F]{64}$/.test(text) ? PrivateKey.fromStringECDSA(text) : PrivateKey.fromStringDer(text);
}

const sameSet = (left: string[], right: string[]): boolean => left.length === right.length && new Set(left).size === left.length && left.every((key) => right.includes(key));

async function balanceTinybar(account: string): Promise<bigint> {
  const { body } = await mirror(`/api/v1/accounts/${account}`);
  return BigInt(body.balance.balance);
}

// ---- step 0: preconditions -------------------------------------------------------------------------------

// The operator key comes from the documented env file; it must be a regular file of this user, unreadable to others.
const OPERATOR_ENV_FILE = join(homedir(), ".config", "ethglobal", "hedera.env");
if (!(await keyFileIsSafe(OPERATOR_ENV_FILE))) fail(`${OPERATOR_ENV_FILE} must be a regular file owned by this user with mode 600`);
// The key may come from any --env-file: check the files node actually loaded too.
const unsafeEnv = await unsafeEnvFile(process.execArgv);
if (unsafeEnv !== null) fail(`${unsafeEnv} must be a regular file owned by this user with mode 600`);
if (process.env.HEDERA_OPERATOR_ID !== OPERATOR) fail(`HEDERA_OPERATOR_ID must be ${OPERATOR}`);
if (!process.env.HEDERA_OPERATOR_KEY) fail("HEDERA_OPERATOR_KEY is not set (use node --env-file)");
const operatorKey = parseOperatorKey(process.env.HEDERA_OPERATOR_KEY);
const operatorPublicKey: string = operatorKey.publicKey.toStringRaw().toLowerCase();

const operatorAccount = (await mirror(`/api/v1/accounts/${OPERATOR}`)).body;
if (operatorAccount?.key?._type !== "ECDSA_SECP256K1") fail(`operator key type on the mirror is ${operatorAccount?.key?._type}, expected ECDSA_SECP256K1`);
if (String(operatorAccount.key.key).toLowerCase() !== operatorPublicKey) fail("operator key from the environment does not match the key on the mirror");

const agentPublicKeys: Record<string, string> = JSON.parse(readFileSync(S1_STATE_FILE, "utf8")).agentPublicKeys;
const slotKeys = AGENTS.map(({ slot }) => String(agentPublicKeys[slot]).toLowerCase());
if (slotKeys.some((key) => !/^(02|03)[0-9a-f]{64}$/.test(key)) || new Set(slotKeys).size !== 3) fail("spikes/s1/state.json agentPublicKeys A, B, C must be three distinct compressed secp256k1 keys");

async function checkTreasury(): Promise<void> {
  const { body } = await mirror(`/api/v1/accounts/${TREASURY}`);
  const key = decodeMirrorKey(body.key);
  if (key === null || key.kind !== "threshold" || key.threshold !== 2 || !sameSet(key.keys, slotKeys)) fail("treasury key on the mirror is not ThresholdKey(2,[A,B,C]) with the agent public keys");
}
await checkTreasury();

const client = Client.forTestnet();
client.setOperator(AccountId.fromString(OPERATOR), operatorKey);
const startBalance = await balanceTinybar(OPERATOR);

let state: Json = loadDeploy() ?? {};
state.network = "hedera-testnet";
state.treasury = TREASURY;
state.operator = OPERATOR;
state.operatorPublicKey = operatorPublicKey;
state.agents ??= {};
AGENTS.forEach(({ label, slot }, index) => {
  state.agents[label] ??= {};
  state.agents[label].hederaPubkey = slotKeys[index];
  state.agents[label].slot = slot;
});
state.topics ??= {};
state.hederaTxs ??= {};
state.pending ??= {};
saveDeploy(state);

// ---- creation with a crash-safe journal ------------------------------------------------------------------
// Before submitting, the transaction id is written to `pending`. If the process dies between the network
// accepting the transaction and us recording the new id, the next run finds the transaction on the mirror
// by that id instead of creating a duplicate.

type Item = { item: string; txName: string; build: (txId: Json) => Json; read: (receipt: Json) => string; record: (entityId: string, txId: string) => void; done: () => boolean };

async function resolvePending(item: Item): Promise<"recorded" | "gone"> {
  const entry = state.pending[item.item];
  for (;;) {
    const { status, body } = await mirror(`/api/v1/transactions/${mirrorTxId(entry.txId)}`);
    if (status === 200) {
      const hit = (body.transactions ?? []).find((tx: Json) => tx.name === item.txName);
      if (hit) {
        if (hit.result !== "SUCCESS") fail(`${item.item}: pending transaction ${entry.txId} ended with ${hit.result}`);
        item.record(hit.entity_id, entry.txId);
        delete state.pending[item.item];
        saveDeploy(state);
        console.log(`recovered ${item.item} = ${hit.entity_id} from pending transaction ${entry.txId}`);
        return "recorded";
      }
    }
    if (Date.now() > entry.validStartMs + NEVER_EXECUTED_AFTER_MS) {
      delete state.pending[item.item];
      saveDeploy(state);
      return "gone";
    }
    await sleep(5_000);
  }
}

async function ensure(item: Item): Promise<void> {
  if (item.done()) { console.log(`ok (exists)  ${item.item}`); return; }
  if (state.pending[item.item] && (await resolvePending(item)) === "recorded") return;
  const txId = TransactionId.generate(AccountId.fromString(OPERATOR));
  const txIdText: string = txId.toString();
  state.pending[item.item] = { txId: txIdText, validStartMs: txId.validStart.toDate().getTime() };
  saveDeploy(state);
  const transaction = item.build(txId);
  const response = await transaction.execute(client);
  const receipt = await response.getReceipt(client);
  if (receipt.status !== Status.Success) fail(`${item.item}: receipt status ${receipt.status.toString()}`);
  const entityId = item.read(receipt);
  item.record(entityId, txIdText);
  delete state.pending[item.item];
  saveDeploy(state);
  console.log(`created       ${item.item} = ${entityId}  (${txIdText})`);
}

// ---- 1. agent fee accounts -------------------------------------------------------------------------------

for (const [index, { label }] of AGENTS.entries()) {
  if (command !== "all") break;
  await ensure({
    item: `fee-account:${label}`,
    txName: "CRYPTOCREATEACCOUNT",
    build: (txId) => new AccountCreateTransaction()
      .setTransactionId(txId)
      .setKeyWithoutAlias(PublicKey.fromStringECDSA(slotKeys[index]))
      .setInitialBalance(new Hbar(FEE_ACCOUNT_HBAR))
      .setAccountMemo(`three-keys ${label} fee`),
    read: (receipt) => receipt.accountId.toString(),
    record: (entityId, txId) => { state.agents[label].feeAccount = entityId; state.hederaTxs[`fee-account:${label}`] = txId; },
    done: () => typeof state.agents[label].feeAccount === "string",
  });
}

// ---- 2. topics (no admin key anywhere: immutable) --------------------------------------------------------

const submitKeyFor = (topic: (typeof TOPICS)[number]): Json | null => {
  if (topic === "requests") return null;
  if (topic === "proposals") return PublicKey.fromStringECDSA(operatorPublicKey);
  return new KeyList(slotKeys.map((key) => PublicKey.fromStringECDSA(key)), 1);
};

for (const topic of command === "heartbeats-topic" ? ["heartbeats"] as const : command === "all" ? TOPICS : []) {
  await ensure({
    item: `topic:${topic}`,
    txName: "CONSENSUSCREATETOPIC",
    build: (txId) => {
      const transaction = new TopicCreateTransaction().setTransactionId(txId).setTopicMemo(`three-keys ${topic}`);
      const key = submitKeyFor(topic);
      return key === null ? transaction : transaction.setSubmitKey(key);
    },
    read: (receipt) => receipt.topicId.toString(),
    record: (entityId, txId) => { state.topics[topic] = entityId; state.hederaTxs[`topic:${topic}`] = txId; },
    done: () => typeof state.topics[topic] === "string",
  });
}

// ---- 2b. web sponsor and fee top-ups --------------------------------------------------------------------

if (command === "web-sponsor") {
  if (typeof state.webSponsor === "string") console.log(`ok (exists)  web sponsor = ${state.webSponsor}`);
  else {
    const keyPath = join(homedir(), ".config", "three-keys", "keys", "web-sponsor.key");
    const plan = webSponsorKeyPlan(existsSync(keyPath), Boolean(state.pending["web-sponsor"]));
    if (plan === "stop") fail(`a web sponsor creation is pending but its key file ${keyPath} is missing`);
    let webSponsorKey: ReturnType<typeof PrivateKey.generateECDSA>;
    if (plan === "generate") {
      mkdirSync(join(homedir(), ".config", "three-keys", "keys"), { recursive: true, mode: 0o700 });
      webSponsorKey = PrivateKey.generateECDSA();
      writeFileSync(keyPath, `${webSponsorKey.toStringRaw()}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } else {
      if (!(await keyFileIsSafe(keyPath))) fail(`${keyPath} must be a regular file owned by this user with mode 600`);
      webSponsorKey = PrivateKey.fromStringECDSA(readFileSync(keyPath, "utf8").trim());
    }
    await ensure({
      item: "web-sponsor", txName: "CRYPTOCREATEACCOUNT",
      build: (txId) => new AccountCreateTransaction().setTransactionId(txId).setKeyWithoutAlias(webSponsorKey.publicKey).setInitialBalance(new Hbar(optionNumber("--hbar", 300))).setAccountMemo("three-keys web sponsor"),
      read: (receipt) => receipt.accountId.toString(),
      record: (entityId, txId) => { state.webSponsor = entityId; state.hederaTxs["web-sponsor"] = txId; },
      done: () => typeof state.webSponsor === "string",
    });
  }
}

if (command === "topup-fees") {
  const targetTinybar = BigInt(Math.round(optionNumber("--to", 60) * 100_000_000));
  for (const { label } of AGENTS) {
    const id = state.agents[label]?.feeAccount;
    if (typeof id !== "string") fail(`fee account for ${label} is missing`);
    const balance = await balanceTinybar(id);
    if (balance < targetTinybar) {
      const missing = targetTinybar - balance;
      const receipt = await (await new TransferTransaction().addHbarTransfer(OPERATOR, Hbar.fromTinybars(-missing)).addHbarTransfer(id, Hbar.fromTinybars(missing)).execute(client)).getReceipt(client);
      if (receipt.status !== Status.Success) fail(`topup ${label}: receipt status ${receipt.status.toString()}`);
    }
    console.log(`${label} fee balance: ${(Number(await balanceTinybar(id)) / 1e8).toFixed(8)} HBAR`);
  }
}

// ---- 3. verify everything from the mirror node -----------------------------------------------------------

const problems: string[] = [];
for (const [index, { label }] of AGENTS.entries()) {
  if (command !== "all" && command !== "topup-fees") break;
  const id: string = state.agents[label].feeAccount;
  const account = await pollMirror(`/api/v1/accounts/${id}`, (body) => body.key !== undefined);
  const key = decodeMirrorKey(account.key);
  if (key?.kind !== "single" || key.key !== slotKeys[index]) problems.push(`fee account ${label} ${id}: key is not the agent public key`);
  if (account.memo !== `three-keys ${label} fee`) problems.push(`fee account ${label} ${id}: unexpected memo`);
  if (BigInt(account.balance.balance) <= 0n) problems.push(`fee account ${label} ${id}: no balance`);
}

for (const topic of command === "heartbeats-topic" ? ["heartbeats"] as const : command === "all" ? TOPICS : []) {
  const id: string = state.topics[topic];
  const body = await pollMirror(`/api/v1/topics/${id}`, (value) => value.topic_id === id);
  if (body.memo !== `three-keys ${topic}`) problems.push(`topic ${topic} ${id}: unexpected memo`);
  if (body.admin_key !== null && body.admin_key !== undefined) problems.push(`topic ${topic} ${id}: has an admin key`);
  const submit = decodeMirrorKey(body.submit_key);
  if (topic === "requests") {
    if (submit !== null) problems.push(`topic requests ${id}: must have no submit key`);
  } else if (topic === "proposals") {
    if (submit?.kind !== "single" || submit.key !== operatorPublicKey) problems.push(`topic proposals ${id}: submit key is not the operator public key`);
  } else if (submit?.kind !== "threshold" || submit.threshold !== 1 || !sameSet(submit.keys, slotKeys)) {
    problems.push(`topic ${topic} ${id}: submit key is not threshold 1 of [A, B, C]`);
  }
}
await checkTreasury();

if (problems.length > 0) {
  for (const problem of problems) console.error(`CHECK FAILED: ${problem}`);
  process.exit(1);
}

if (Object.keys(state.pending).length === 0) { delete state.pending; saveDeploy(state); }
const spentTinybar = startBalance - (await balanceTinybar(OPERATOR));
console.log(`mirror checks ok: ${AGENTS.length} fee accounts, ${TOPICS.length} topics, treasury key unchanged`);
console.log(`operator balance change this run: ${(Number(spentTinybar) / 1e8).toFixed(4)} HBAR (mirror may lag a few seconds)`);
console.log(`state: ${DEPLOY_FILE}`);
client.close();
