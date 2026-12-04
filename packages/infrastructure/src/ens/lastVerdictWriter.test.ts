import { describe, expect, it } from "vitest";
import { EnsLastVerdictWriter } from "./lastVerdictWriter.js";

const key = "1".repeat(64);
const resolver = `0x${"a".repeat(40)}` as const;

describe("EnsLastVerdictWriter", () => {
  it("resolves the agent subname and writes last-verdict with DNS bytes", async () => {
    const calls: unknown[] = [];
    const writer = new EnsLastVerdictWriter("claude", "threekeys.eth", key, "https://rpc.example", {
      public: { getEnsResolver: async (input) => { calls.push(input); return resolver; }, waitForTransactionReceipt: async () => ({ status: "success" }) },
      wallet: { writeContract: async (input) => { calls.push(input); return `0x${"b".repeat(64)}`; } },
    });
    await writer.resolve(); await writer.write("value");
    expect(calls[0]).toEqual({ name: "claude.threekeys.eth" });
    expect(calls[1]).toMatchObject({ address: resolver, functionName: "setText", args: [expect.stringMatching(/^0x/), "last-verdict", "value"] });
  });
  it("retries only retryable nonce failures", async () => {
    let attempts = 0; const sleeps: number[] = [];
    const writer = new EnsLastVerdictWriter("claude", "threekeys.eth", key, "https://rpc.example", {
      public: { getEnsResolver: async () => resolver, waitForTransactionReceipt: async () => ({ status: "success" }) },
      wallet: { writeContract: async () => { if (++attempts === 1) throw new Error("nonce too low"); return `0x${"b".repeat(64)}`; } },
    }, async (ms) => { sleeps.push(ms); });
    await writer.write("value");
    expect(attempts).toBe(2); expect(sleeps).toEqual([8_000]);
  });
  it("makes at most three send attempts before giving up", async () => {
    let attempts = 0; const sleeps: number[] = [];
    const writer = new EnsLastVerdictWriter("claude", "threekeys.eth", key, "https://rpc.example", {
      public: { getEnsResolver: async () => resolver, waitForTransactionReceipt: async () => ({ status: "success" }) },
      wallet: { writeContract: async () => { attempts += 1; throw new Error("nonce too low"); } },
    }, async (ms) => { sleeps.push(ms); });
    await expect(writer.write("value")).rejects.toThrow("nonce too low");
    expect(attempts).toBe(3); expect(sleeps).toEqual([8_000, 8_000]);
  });
  it("throws non-retryable failures without another send", async () => {
    let attempts = 0;
    const writer = new EnsLastVerdictWriter("claude", "threekeys.eth", key, "https://rpc.example", {
      public: { getEnsResolver: async () => resolver, waitForTransactionReceipt: async () => ({ status: "success" }) },
      wallet: { writeContract: async () => { attempts += 1; throw new Error("execution reverted"); } },
    });
    await expect(writer.write("value")).rejects.toThrow("execution reverted"); expect(attempts).toBe(1);
  });
  it("throws when the receipt was reverted", async () => {
    const writer = new EnsLastVerdictWriter("claude", "threekeys.eth", key, "https://rpc.example", {
      public: { getEnsResolver: async () => resolver, waitForTransactionReceipt: async () => ({ status: "reverted" }) },
      wallet: { writeContract: async () => `0x${"b".repeat(64)}` },
    });
    await expect(writer.write("value")).rejects.toThrow("reverted");
  });
  it("rejects malformed key text without echoing it", () => {
    const malformed = "not-a-sepolia-key";
    expect(() => new EnsLastVerdictWriter("claude", "threekeys.eth", malformed, "https://rpc.example")).toThrow("Sepolia key is malformed");
    try { new EnsLastVerdictWriter("claude", "threekeys.eth", malformed, "https://rpc.example"); } catch (error) { expect(String(error)).not.toContain(malformed); }
  });
});
