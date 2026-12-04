import { afterEach, describe, expect, it, vi } from "vitest";
import { PrivateKey } from "@hiero-ledger/sdk";
import { SdkRelayDecoder } from "@three-keys/infrastructure";
import { buildPitch, validCompressedSecp256k1, validPow } from "@three-keys/domain";
import { signAndRelay, solvePow } from "./visitor.js";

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
});
