import { AccountId, Client, PrivateKey, Timestamp, TopicId, TopicMessageSubmitTransaction, TransactionId } from "@hiero-ledger/sdk";
import { sha256 } from "@noble/hashes/sha2.js";
import { leadingZeroBits } from "@three-keys/domain";

export type Visitor = { accountId: string; privateKeyHex: string };
const storageKey = "three-keys-visitor-v1";
const NODES = ["0.0.3", "0.0.4", "0.0.5"];

export function loadVisitor(): Visitor | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (typeof value === "object" && value !== null && typeof (value as Visitor).accountId === "string" && typeof (value as Visitor).privateKeyHex === "string") return value as Visitor;
  } catch { /* storage may be blocked */ }
  return null;
}
function saveVisitor(visitor: Visitor): void { try { localStorage.setItem(storageKey, JSON.stringify(visitor)); } catch { /* the session still works, the key just is not kept */ } }

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  let body: unknown = null;
  try { body = await response.json(); } catch { /* handled below */ }
  if (!response.ok) throw new Error(typeof (body as { error?: unknown } | null)?.error === "string" ? (body as { error: string }).error : `request failed (${response.status})`);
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

/** Generates the key here, proves work, and asks the server to fund an account for that public key. */
export async function createAccount(onProgress: (attempts: number, expected: number) => void): Promise<Visitor> {
  const challenge = await api<{ id: string; salt: string; bits: number; expiresAt: number; mac: string }>("/api/challenge", { method: "POST" });
  const privateKey = PrivateKey.generateECDSA(); const publicKey = privateKey.publicKey.toStringRaw();
  const nonce = await solvePow(challenge.salt, publicKey, challenge.bits, (attempts) => onProgress(attempts, 2 ** challenge.bits));
  const created = await api<{ accountId: string }>("/api/visitor", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ publicKey, challengeId: challenge.id, salt: challenge.salt, expiresAt: challenge.expiresAt, mac: challenge.mac, nonce }) });
  const visitor = { accountId: created.accountId, privateKeyHex: privateKey.toStringRaw() }; saveVisitor(visitor); return visitor;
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
