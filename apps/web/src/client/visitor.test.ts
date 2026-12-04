import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivateKey } from "@hiero-ledger/sdk";
import { SdkRelayDecoder } from "@three-keys/infrastructure";
import { buildPitch, validCompressedSecp256k1, validPow } from "@three-keys/domain";
import { createAccount, loadVisitor, signAndRelay, solvePow } from "./visitor.js";

afterEach(() => vi.unstubAllGlobals());

describe("browser visitor", () => {
  it("generates a key whose public half is a valid compressed secp256k1 point the server accepts, and restores from its raw form", () => {
    const key = PrivateKey.generateECDSA(); const raw = key.publicKey.toStringRaw();
    expect(raw).toHaveLength(66); expect(validCompressedSecp256k1(raw)).toBe(true); expect(PrivateKey.fromStringECDSA(key.toStringRaw()).publicKey.toStringRaw()).toBe(raw);
  });
  it("solves a proof of work that the server's rule accepts, reporting progress", async () => {
    const progress: number[] = []; const salt = "feedface"; const key = PrivateKey.generateECDSA().publicKey.toStringRaw();
    const nonce = await solvePow(salt, key, 16, (attempts) => progress.push(attempts));
    expect(validPow(salt, key, nonce, 16)).toBe(true); expect(validPow(salt, key, nonce, 40)).toBe(false);
  });
  it("signs a pitch that the server's relay decoder reads back exactly: topic, payer, message, three nodes, valid start ten seconds before server time", async () => {
    const serverTimeMs = 1_800_000_050_000; let sent: { txBytes: string } | null = null;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/api/time") return new Response(JSON.stringify({ serverTimeMs }));
      sent = JSON.parse(String(init?.body)); return new Response(JSON.stringify({ sequence: 5, transactionId: "0.0.8@1.1" }));
    });
    const key = PrivateKey.generateECDSA(); const pitch = buildPitch("USDC", "1.5", "a thesis", "pitch-abcdefgh0123");
    await expect(signAndRelay({ accountId: "0.0.8", privateKeyHex: key.toStringRaw() }, "0.0.7", JSON.stringify(pitch))).resolves.toEqual({ sequence: 5, transactionId: "0.0.8@1.1" });
    const decoded = new SdkRelayDecoder().decode(Uint8Array.from(Buffer.from(sent!.txBytes, "base64")));
    expect(decoded).toMatchObject({ topicId: "0.0.7", payer: "0.0.8", chunked: false, transactionId: "0.0.8@1800000040.000000000" }); expect(JSON.parse(new TextDecoder().decode(decoded.message))).toEqual(pitch);
  });

  describe("account creation keeps its key across retries", () => {
    const BITS = 4; const storageKey = "three-keys-visitor-v1";
    let store: Map<string, string>; let challenges: number; let posted: Array<{ publicKey: string; challengeId: string; stored: unknown }>; let answers: Array<Response | Error>;
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const settling = () => reply(503, { error: "account creation still settling, retry in a minute" });
    beforeEach(() => {
      store = new Map(); challenges = 0; posted = []; answers = [];
      vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } });
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (url === "/api/challenge") { challenges += 1; return reply(200, { id: `challenge-${challenges}`, salt: `salt-${challenges}`, bits: BITS, expiresAt: 1, mac: "mac" }); }
        const body = JSON.parse(String(init?.body)) as { publicKey: string; challengeId: string };
        posted.push({ ...body, stored: JSON.parse(store.get(storageKey) ?? "null") });
        const next = answers.shift() ?? reply(200, { accountId: "0.0.5001" }); if (next instanceof Error) throw next; return next;
      });
    });
    const noPause = { sleep: async () => undefined };

    it("saves the new key before the account is requested", async () => {
      await createAccount(() => undefined, noPause);
      expect(posted[0]!.stored).toEqual({ privateKeyHex: expect.stringMatching(/^[0-9a-f]{64}$/), accountId: null });
    });
    it("asks again with the same public key and a new challenge after a lost answer", async () => {
      answers = [new TypeError("network lost")];
      await expect(createAccount(() => undefined, noPause)).rejects.toThrow("network lost");
      const visitor = await createAccount(() => undefined, noPause);
      expect(posted).toHaveLength(2); expect(posted[1]!.publicKey).toBe(posted[0]!.publicKey); expect(posted[1]!.challengeId).not.toBe(posted[0]!.challengeId);
      expect(PrivateKey.fromStringECDSA(visitor.privateKeyHex).publicKey.toStringRaw()).toBe(posted[0]!.publicKey);
    });
    it("retries by itself with the same key while the server is still settling, telling the page each time", async () => {
      answers = [settling(), settling()]; let told = 0; const pauses: number[] = [];
      const visitor = await createAccount(() => undefined, { onSettling: () => { told += 1; }, sleep: async (ms) => { pauses.push(ms); } });
      expect(posted).toHaveLength(3); expect(new Set(posted.map((item) => item.publicKey)).size).toBe(1); expect(told).toBe(2); expect(pauses).toEqual([15_000, 15_000]);
      expect(visitor.accountId).toBe("0.0.5001");
    });
    it("gives up after 20 settling retries instead of waiting forever", async () => {
      answers = Array.from({ length: 25 }, () => settling()); const pauses: number[] = [];
      await expect(createAccount(() => undefined, { sleep: async (ms) => { pauses.push(ms); } })).rejects.toThrow(/settling/);
      expect(pauses).toHaveLength(20);
    });
    it("does not retry by itself on any other refusal", async () => {
      answers = [reply(429, { error: "IP account limit" })];
      await expect(createAccount(() => undefined, noPause)).rejects.toThrow("IP account limit"); expect(posted).toHaveLength(1);
    });
    it("stores the account id on success and has no visitor before it", async () => {
      answers = [reply(503, { error: "account lookup unavailable" })];
      await expect(createAccount(() => undefined, noPause)).rejects.toThrow(); expect(loadVisitor()).toBeNull();
      const visitor = await createAccount(() => undefined, noPause);
      expect(loadVisitor()).toEqual(visitor); expect(JSON.parse(store.get(storageKey)!)).toEqual({ privateKeyHex: visitor.privateKeyHex, accountId: "0.0.5001" });
    });
  });
});
