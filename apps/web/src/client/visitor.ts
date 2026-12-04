import { AccountId, Client, PrivateKey, Timestamp, TopicId, TopicMessageSubmitTransaction, TransactionId } from "@hiero-ledger/sdk";
import { sha256 } from "@noble/hashes/sha2.js";
import { leadingZeroBits } from "@three-keys/domain";

export type Visitor = { accountId: string; privateKeyHex: string };
/** What the browser keeps: the key is saved before the account is requested, the account id only once the server has answered. */
type StoredVisitor = { privateKeyHex: string; accountId: string | null };
const storageKey = "three-keys-visitor-v1";
const NODES = ["0.0.3", "0.0.4", "0.0.5"];
/** The server answers 503 "still settling" for up to 180 s; the client waits this long between retries and gives up after about five minutes. */
const SETTLING_PAUSE_MS = 15_000; const SETTLING_RETRIES = 20;

export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }

function readStored(): StoredVisitor | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (typeof value === "object" && value !== null && typeof (value as StoredVisitor).privateKeyHex === "string" && (typeof (value as StoredVisitor).accountId === "string" || (value as StoredVisitor).accountId === null)) return value as StoredVisitor;
  } catch { /* storage may be blocked */ }
  return null;
}
function writeStored(visitor: StoredVisitor): void { try { localStorage.setItem(storageKey, JSON.stringify(visitor)); } catch { /* the session still works, the key just is not kept */ } }

/** A visitor with an account; a key that is only waiting for its account is not one. */
export function loadVisitor(): Visitor | null {
  const stored = readStored();
  return stored !== null && stored.accountId !== null ? { accountId: stored.accountId, privateKeyHex: stored.privateKeyHex } : null;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  let body: unknown = null;
  try { body = await response.json(); } catch { /* handled below */ }
  if (!response.ok) throw new ApiError(typeof (body as { error?: unknown } | null)?.error === "string" ? (body as { error: string }).error : `request failed (${response.status})`, response.status);
  return body as T;
}

/** Same proof the server checks: sha256(salt:publicKey:nonce) with `bits` leading zero bits; yields to the page every 20k attempts. */
export async function solvePow(salt: string, publicKey: string, bits: number, onProgress: (attempts: number) => void): Promise<string> {
  const encoder = new TextEncoder();
  for (let nonce = 0; ; nonce += 1) {
    if (leadingZeroBits(sha256(encoder.encode(`${salt}:${publicKey}:${nonce}`))) >= bits) return String(nonce);
    if (nonce > 0 && nonce % 20_000 === 0) { onProgress(nonce); await new Promise<void>((resolve) => setTimeout(resolve)); }
  }
}

const stillSettling = (cause: unknown): boolean => cause instanceof ApiError && cause.status === 503 && /still settling/.test(cause.message);

/**
 * Generates the key here once and keeps it before asking for an account, so that every retry (a lost answer, a server still settling the
 * first attempt) asks for the same key's account with a fresh challenge and never pays for a second one. A settling server is retried
 * after a pause; any other failure leaves the saved key for the next press.
 */
export async function createAccount(onProgress: (attempts: number, expected: number) => void, hooks: { onSettling?: () => void; sleep?: (ms: number) => Promise<void> } = {}): Promise<Visitor> {
  const stored = readStored();
  if (stored !== null && stored.accountId !== null) return { accountId: stored.accountId, privateKeyHex: stored.privateKeyHex };
  let privateKey: PrivateKey | null = null;
  if (stored !== null) { try { privateKey = PrivateKey.fromStringECDSA(stored.privateKeyHex); } catch { /* an unusable key cannot own an account: start over */ } }
  const reused = privateKey !== null; privateKey ??= PrivateKey.generateECDSA();
  const privateKeyHex = privateKey.toStringRaw(); const publicKey = privateKey.publicKey.toStringRaw();
  if (!reused) writeStored({ privateKeyHex, accountId: null });
  const sleep = hooks.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt += 1) {
    const challenge = await api<{ id: string; salt: string; bits: number; expiresAt: number; mac: string }>("/api/challenge", { method: "POST" });
    const nonce = await solvePow(challenge.salt, publicKey, challenge.bits, (attempts) => onProgress(attempts, 2 ** challenge.bits));
    try {
      const created = await api<{ accountId: string }>("/api/visitor", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ publicKey, challengeId: challenge.id, salt: challenge.salt, expiresAt: challenge.expiresAt, mac: challenge.mac, nonce }) });
      writeStored({ privateKeyHex, accountId: created.accountId }); return { accountId: created.accountId, privateKeyHex };
    } catch (cause) {
      if (!stillSettling(cause) || attempt >= SETTLING_RETRIES) throw cause;
      hooks.onSettling?.(); await sleep(SETTLING_PAUSE_MS);
    }
  }
}

/** Signs the pitch as the visitor with an explicit valid start from server time, frozen for three nodes; the server only relays the bytes. */
export async function signAndRelay(visitor: Visitor, requestsTopic: string, pitchJson: string): Promise<{ sequence: number; transactionId: string }> {
  const { serverTimeMs } = await api<{ serverTimeMs: number }>("/api/time");
  const client = Client.forTestnet();
  try {
    const transaction = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(requestsTopic)).setMessage(pitchJson)
      .setTransactionId(TransactionId.withValidStart(AccountId.fromString(visitor.accountId), Timestamp.fromDate(new Date(serverTimeMs - 10_000))))
      .setNodeAccountIds(NODES.map((node) => AccountId.fromString(node))).freezeWith(client);
    await transaction.sign(PrivateKey.fromStringECDSA(visitor.privateKeyHex));
    let binary = ""; for (const byte of transaction.toBytes()) binary += String.fromCharCode(byte);
    return await api<{ sequence: number; transactionId: string }>("/api/relay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ txBytes: btoa(binary) }) });
  } finally { client.close(); }
}
