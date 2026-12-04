import { describe, expect, it } from "vitest";
import { EnsNameService } from "./nameService.js";

describe("EnsNameService", () => {
  it("uses parent committee labels and resolves all member data through ENS", async () => {
    const records: Record<string, string> = {
      "threekeys.eth:committee": "claude,gpt", "threekeys.eth:hedera-treasury": "0.0.7",
      "threekeys.eth:hcs-requests": "0.0.8", "threekeys.eth:hcs-proposals": "0.0.9", "threekeys.eth:hcs-verdicts": "0.0.10", "threekeys.eth:hcs-heartbeats": "0.0.11",
      "claude.threekeys.eth:hedera-pubkey": "02" + "a".repeat(64), "claude.threekeys.eth:hedera-account": "0.0.1", "claude.threekeys.eth:vendor": "anthropic", "claude.threekeys.eth:model": "claude", "claude.threekeys.eth:agent-context": "risk",
      "gpt.threekeys.eth:hedera-pubkey": "03" + "b".repeat(64), "gpt.threekeys.eth:hedera-account": "0.0.2", "gpt.threekeys.eth:vendor": "openai", "gpt.threekeys.eth:model": "gpt", "gpt.threekeys.eth:agent-context": "growth",
    };
    const client = { getEnsText: async ({ name, key }: { name: string; key: string }) => records[`${name}:${key}`] ?? null };
    await expect(new EnsNameService("https://sepolia.example", client as never).readCommittee("threekeys.eth")).resolves.toEqual({
      members: [
        { name: "claude.threekeys.eth", label: "claude", hederaPubkey: records["claude.threekeys.eth:hedera-pubkey"], hederaAccount: "0.0.1", vendor: "anthropic", model: "claude", agentContext: "risk" },
        { name: "gpt.threekeys.eth", label: "gpt", hederaPubkey: records["gpt.threekeys.eth:hedera-pubkey"], hederaAccount: "0.0.2", vendor: "openai", model: "gpt", agentContext: "growth" },
      ], treasuryAccountId: "0.0.7", topics: { requests: "0.0.8", proposals: "0.0.9", verdicts: "0.0.10", heartbeats: "0.0.11" },
    });
  });

  it("leaves an absent heartbeat record unset", async () => {
    const records: Record<string, string> = { "threekeys.eth:committee": "claude", "threekeys.eth:hedera-treasury": "0.0.7", "threekeys.eth:hcs-requests": "0.0.8", "threekeys.eth:hcs-proposals": "0.0.9", "threekeys.eth:hcs-verdicts": "0.0.10", "claude.threekeys.eth:hedera-pubkey": "02" + "a".repeat(64), "claude.threekeys.eth:hedera-account": "0.0.1", "claude.threekeys.eth:vendor": "x", "claude.threekeys.eth:model": "x", "claude.threekeys.eth:agent-context": "x" };
    const client = { getEnsText: async ({ name, key }: { name: string; key: string }) => records[`${name}:${key}`] ?? null };
    const committee = await new EnsNameService("https://sepolia.example", client as never).readCommittee("threekeys.eth");
    expect(committee.topics.heartbeats).toBeUndefined();
  });

  it("throws with the missing ENS record name", async () => {
    const client = { getEnsText: async () => null };
    await expect(new EnsNameService("https://sepolia.example", client as never).readCommittee("threekeys.eth")).rejects.toThrow("threekeys.eth:committee");
  });

  it("adds the agent's resolver and last verdict, and survives their failure", async () => {
    const records: Record<string, string> = { "threekeys.eth:committee": "claude", "threekeys.eth:hedera-treasury": "0.0.7", "threekeys.eth:hcs-requests": "0.0.8", "threekeys.eth:hcs-proposals": "0.0.9", "threekeys.eth:hcs-verdicts": "0.0.10", "claude.threekeys.eth:hedera-pubkey": "02" + "a".repeat(64), "claude.threekeys.eth:hedera-account": "0.0.1", "claude.threekeys.eth:vendor": "x", "claude.threekeys.eth:model": "x", "claude.threekeys.eth:agent-context": "x", "claude.threekeys.eth:last-verdict": "yes: pitch-1" };
    const good = { getEnsText: async ({ name, key }: { name: string; key: string }) => records[`${name}:${key}`] ?? null, getEnsResolver: async () => "0x00000000000000000000000000000000000000aa" };
    const withExtras = await new EnsNameService("https://sepolia.example", good as never).readCommittee("threekeys.eth");
    expect(withExtras.members[0]).toMatchObject({ lastVerdict: "yes: pitch-1", resolver: "0x00000000000000000000000000000000000000aa" });
    const broken = { getEnsText: async ({ name, key }: { name: string; key: string }) => { if (key === "last-verdict") throw new Error("rpc"); return records[`${name}:${key}`] ?? null; }, getEnsResolver: async () => { throw new Error("rpc"); } };
    const without = await new EnsNameService("https://sepolia.example", broken as never).readCommittee("threekeys.eth");
    expect(without.members[0]).not.toHaveProperty("lastVerdict"); expect(without.members[0]).not.toHaveProperty("resolver");
  });
});
