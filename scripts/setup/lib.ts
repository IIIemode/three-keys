// Shared helpers of the setup scripts. Secrets: nothing here prints a key; the operator key comes from the
// environment (node --env-file), agent Sepolia keys from files outside the repo.
// The setup scripts are not a workspace package, so the SDK and viem are resolved through the infrastructure
// package, which already depends on both (no new dependency, no lockfile change).
import { createRequire } from "node:module";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEPLOY_FILE = join(ROOT, "deploy", "testnet.json");
export const S1_STATE_FILE = join(ROOT, "spikes", "s1", "state.json");
export const MIRROR = "https://testnet.mirrornode.hedera.com";

const infraRequire = createRequire(join(ROOT, "packages", "infrastructure", "package.json"));
export const sdk = infraRequire("@hiero-ledger/sdk");
export const viem = infraRequire("viem");
export const viemAccounts = infraRequire("viem/accounts");
export const viemChains = infraRequire("viem/chains");
export const viemEns = infraRequire("viem/ens");
const sdkRequire = createRequire(infraRequire.resolve("@hiero-ledger/sdk"));
export const proto = sdkRequire("@hiero-ledger/proto").proto;

export type Json = any;

/** Public ids only. Written through a temp file and a rename, so a crash never leaves a half-written file. */
export function saveDeploy(state: Json): void {
  const tmp = `${DEPLOY_FILE}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  renameSync(tmp, DEPLOY_FILE);
}

export function loadDeploy(): Json | null {
  return existsSync(DEPLOY_FILE) ? JSON.parse(readFileSync(DEPLOY_FILE, "utf8")) : null;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function mirror(path: string): Promise<{ status: number; body: Json }> {
  const response = await fetch(MIRROR + path, { signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  let body: Json;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: response.status, body };
}

/** Poll the mirror node until `accept(body)` is truthy (mirror lags a few seconds behind consensus). */
export async function pollMirror(path: string, accept: (body: Json) => boolean, timeoutMs = 90_000): Promise<Json> {
  const started = Date.now();
  let last: { status: number; body: Json } | undefined;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await mirror(path);
      if (last.status === 200 && accept(last.body)) return last.body;
    } catch { /* transient network error: retry */ }
    await sleep(2_000);
  }
  throw new Error(`mirror poll timed out: ${path} (last status ${last?.status})`);
}

export type DecodedKey = { kind: "single"; key: string } | { kind: "threshold"; threshold: number; keys: string[] };

function compressed(bytes: Uint8Array | undefined): string {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 33) throw new Error("key is not a compressed secp256k1 key");
  return Buffer.from(bytes).toString("hex");
}

/** Decodes a mirror key object (`ECDSA_SECP256K1` or `ProtobufEncoded`). Anything else throws. */
export function decodeMirrorKey(key: Json): DecodedKey | null {
  if (key === null || key === undefined) return null;
  if (key._type === "ECDSA_SECP256K1") return { kind: "single", key: String(key.key).toLowerCase() };
  if (key._type !== "ProtobufEncoded") throw new Error(`unsupported mirror key type ${key._type}`);
  const decoded = proto.Key.decode(Buffer.from(key.key, "hex"));
  if (decoded.thresholdKey) {
    return { kind: "threshold", threshold: decoded.thresholdKey.threshold, keys: decoded.thresholdKey.keys.keys.map((k: Json) => compressed(k.ECDSASecp256k1)) };
  }
  if (decoded.keyList) return { kind: "threshold", threshold: decoded.keyList.keys.length, keys: decoded.keyList.keys.map((k: Json) => compressed(k.ECDSASecp256k1)) };
  return { kind: "single", key: compressed(decoded.ECDSASecp256k1) };
}

/** Mirror transaction id form `0.0.x-sss-nnnnnnnnn` from the SDK form `0.0.x@sss.nnn`. */
export function mirrorTxId(txId: string): string {
  const [account, stamp] = txId.replace(/\?scheduled$/, "").split("@");
  const [sec, nanos] = stamp!.split(".");
  return `${account}-${sec}-${nanos!.padStart(9, "0")}`;
}
