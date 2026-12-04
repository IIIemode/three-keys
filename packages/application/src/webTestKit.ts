import { createHash } from "node:crypto";
import { validPow } from "@three-keys/domain";
import type { CommitteeMember, MirrorPort, TopicMessage, VerdictVerifierPort } from "./ports.js";

/** Real compressed secp256k1 points (scalars 1..12 repeated per byte), for tests that need a valid key. */
export const publicKeys = ["031b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f", "024d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766", "02531fe6068134503d2723133227c867ac8fa6c83c537e9a44c3c5bdbdcb1fe337", "03462779ad4aad39514614751a71085f2f10e1c7a593e4e030efb5b8721ce55b0b", "0362c0a046dacce86ddd0343c6d3c7c79c2208ba0d9c9cf24a6d046d21d21f90f7", "03f006a18d5653c4edf5391ff23a61f03ff83d237e880ee61187fa9f379a028e0a", "02989c0b76cb563971fdc9bef31ec06c3560f3249d6ee9e5d83c57625596e05f6f", "03f991f944d1e1954a7fc8b9bf62e0d78f015f4c07762d505e20e6c45260a3661b", "0256b328b30c8bf5839e24058747879408bdb36241dc9c2e7c619faa12b2920967", "03f76a39d05686e34a4420897e359371836145dd3973e3982568b60f8433adde6e", "02552c630b64b54bf50210c9e253d38bd4949c72e22873500f6285c2bede312a84", "030f0fb9a244ad31a369ee02b7abfbbb0bfa3812b9a39ed93346d03d67d412d177"];

export function solvePow(salt: string, publicKey: string, bits: number): string {
  for (let nonce = 0; ; nonce += 1) if (validPow(salt, publicKey, String(nonce), bits)) return String(nonce);
}

/** A stand-in signature scheme: valid exactly when it was produced for this key and payload. */
export function fakeSignature(publicKey: string, payloadJson: string): string {
  const half = createHash("sha256").update(`${publicKey}|${payloadJson}`).digest("hex");
  return half + half;
}
export const fakeVerifier: VerdictVerifierPort = { verify: (publicKey, payload, signature) => signature === fakeSignature(publicKey, payload) };

export const encodeMessage = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64");
export function topicMessage(sequenceNumber: number, value: unknown, extra: Partial<TopicMessage> = {}): TopicMessage {
  return { sequenceNumber, consensusTimestamp: "1000.000000001", payerAccountId: "0.0.9", messageBase64: encodeMessage(value), chunkTotal: 1, ...extra };
}

export const committeeMembers: CommitteeMember[] = ["claude", "gpt", "gemini"].map((label, index) => ({
  name: `${label}.threekeys.eth`, label, hederaPubkey: publicKeys[index + 6]!, hederaAccount: `0.0.${100 + index}`, vendor: label, model: `${label}-model`, agentContext: `${label} persona`,
}));

export type CountingMirror = MirrorPort & { calls: { total: number } };

/** A MirrorPort whose every call is counted and which answers an empty world unless overridden. */
export function fakeMirror(overrides: Partial<MirrorPort> = {}): CountingMirror {
  const calls = { total: 0 };
  const base: MirrorPort = {
    getSchedule: async () => null, listOpenTreasurySchedules: async () => [], treasuryOutflowLast24hTinybar: async () => 0n,
    treasuryBalanceTinybar: async () => 1_000_000_000_000n, accountBalanceTinybar: async () => 1_000_000_000_000n, accountIdByEvmAddress: async () => null,
    accountKey: async () => null, topicSubmitKey: async () => null, topicMessagesAfter: async () => [], topicMessagesPage: async () => [], latestTopicMessages: async () => [],
    topicHeadSequence: async () => 0, topicMessage: async () => null, payerWasCreatedBy: async () => false, transactionById: async () => null, scheduledInnerResult: async () => null,
    latestTransactionTimestamp: async () => 0n, simulateContractCall: async () => ({ ok: true }),
  };
  const merged = { ...base, ...overrides } as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const counted = Object.fromEntries(Object.entries(merged).map(([name, method]) => [name, (...args: unknown[]) => { calls.total += 1; return method(...args); }]));
  return Object.assign(counted as unknown as MirrorPort, { calls });
}
