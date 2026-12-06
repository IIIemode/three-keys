// Shared helpers for spikes S1/S2. Throwaway code, never imported by packages.
// Secrets: the operator key comes from process.env (loaded with --env-file),
// agent keys from files outside the repo. Nothing here prints a private key.
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, PrivateKey, AccountId } from "@hiero-ledger/sdk";
import { keyFileIsSafe, unsafeEnvFile } from "../../packages/infrastructure/src/store/keyFile.ts";

export const MIRROR = "https://testnet.mirrornode.hedera.com";
export const HASHSCAN = "https://hashscan.io/testnet";
const HERE = dirname(fileURLToPath(import.meta.url));
export const STATE_FILE = join(HERE, "state.json");
const KEY_DIR = join(homedir(), ".config", "three-keys", "keys");
const UNSAFE = "must be a regular file owned by this user with mode 600";

// The operator key arrives through --env-file: refuse to load at all when that file is not a regular file of this user with mode 600.
const unsafeEnv = await unsafeEnvFile(process.execArgv);
if (unsafeEnv !== null) throw new Error(`${unsafeEnv} ${UNSAFE}`);

export function parsePrivateKey(raw) {
  const s = raw.trim().replace(/^0x/i, "");
  if (/^[0-9a-fA-F]{64}$/.test(s)) return PrivateKey.fromStringECDSA(s);
  return PrivateKey.fromStringDer(s);
}

export function operator() {
  const id = process.env.HEDERA_ACCOUNT_ID;
  const raw = process.env.HEDERA_PRIVATE_KEY;
  if (!id || !raw) throw new Error("operator env not loaded (use --env-file)");
  const key = parsePrivateKey(raw);
  return { id: AccountId.fromString(id), key };
}

export function client() {
  const op = operator();
  const c = Client.forTestnet();
  c.setOperator(op.id, op.key);
  return { client: c, op };
}

/** The spike key directory, created with mode 700 if missing; refused when it is a link, someone else's, or open to others. */
export function keyDir() {
  if (!existsSync(KEY_DIR)) mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  const dir = lstatSync(KEY_DIR);
  if (!dir.isDirectory() || dir.uid !== process.geteuid?.() || (dir.mode & 0o077) !== 0) throw new Error("key directory must be a directory owned by this user with mode 700");
  return KEY_DIR;
}

/** Creates a new key file in the key directory. "wx" creates the file or fails: a link planted at the path (existsSync is false for a dangling one) is never followed, and an existing key is never overwritten. */
export async function writeNewKeyFile(fileName, text) {
  const file = join(keyDir(), fileName);
  writeFileSync(file, text, { mode: 0o600, flag: "wx" });
  chmodSync(file, 0o600);
  if (!(await keyFileIsSafe(file))) throw new Error(`${fileName} ${UNSAFE}`);
  return file;
}

/** Load or generate agent keys A, B, C (ECDSA secp256k1). Prints nothing secret. */
export async function agentKeys() {
  // Spikes sign with real agent keys and bypass the production policy by design: never load them unarmed.
  if (process.env.SPIKE_ARM_SIGNING !== "1") throw new Error("spikes sign with agent keys and bypass policy: set SPIKE_ARM_SIGNING=1 to run");
  keyDir();
  const out = {};
  for (const name of ["a", "b", "c"]) {
    const file = join(KEY_DIR, `agent-${name}.key`);
    let key;
    if (existsSync(file)) {
      if (!(await keyFileIsSafe(file))) throw new Error(`agent-${name}.key ${UNSAFE}`);
      key = PrivateKey.fromStringECDSA(readFileSync(file, "utf8").trim().replace(/^0x/i, ""));
    } else {
      key = PrivateKey.generateECDSA();
      await writeNewKeyFile(`agent-${name}.key`, key.toStringRaw() + "\n");
    }
    out[name.toUpperCase()] = key;
  }
  return out;
}

export function loadState() {
  return existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};
}
export function saveState(patch) {
  const s = { ...loadState(), ...patch };
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + "\n");
  return s;
}

export async function mirror(path, init) {
  const r = await fetch(MIRROR + path, init);
  const text = await r.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
}

/** Poll mirror until pred(body) is truthy; returns {body, ms}. */
export async function pollMirror(path, pred, { timeoutMs = 60000, everyMs = 1000 } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    last = await mirror(path);
    if (last.status === 200 && pred(last.body)) return { body: last.body, ms: Date.now() - t0 };
    await new Promise((r) => setTimeout(r, everyMs));
  }
  throw new Error(`pollMirror timeout ${path}: last status ${last?.status}`);
}

/** Mirror transaction id form: 0.0.x-sss-nnn */
export function mirrorTxId(txId) {
  const s = txId.toString().replace(/\?scheduled$/, ""); // 0.0.x@sss.nnn[?scheduled]
  const [acct, ts] = s.split("@");
  const [sec, nano] = ts.split(".");
  return `${acct}-${sec}-${nano}`;
}

export const bigintJson = (k, v) => (typeof v === "bigint" ? v.toString() : v);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
