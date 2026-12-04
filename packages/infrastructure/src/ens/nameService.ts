import type { CommitteeMember, NameServicePort } from "@three-keys/application";
import { createPublicClient, http, type PublicClient } from "viem";
import { sepolia } from "viem/chains";

type Client = Pick<PublicClient, "getEnsText"> & { getEnsResolver?: PublicClient["getEnsResolver"] };

export class EnsNameService implements NameServicePort {
  private readonly client: Client;

  constructor(rpcUrl: string, client?: Client) {
    this.client = client ?? createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
  }

  private async text(name: string, key: string): Promise<string> {
    const value = await this.client.getEnsText({ name, key });
    if (value === null || value === "") throw new Error(`missing ENS text record ${name}:${key}`);
    return value;
  }

  private async optional<T>(read: () => Promise<T | null>): Promise<T | undefined> {
    try { return (await read()) ?? undefined; } catch { return undefined; }
  }

  async readCommittee(parentName: string): Promise<{ members: CommitteeMember[]; treasuryAccountId: string; topics: { requests: string; proposals: string; verdicts: string; heartbeats?: string } }> {
    const labels = (await this.text(parentName, "committee")).split(",").map((label) => label.trim()).filter(Boolean);
    const members = await Promise.all(labels.map(async (label) => {
      const name = `${label}.${parentName}`;
      // Display-only records: a failed read must never fail the committee read the agents depend on.
      const lastVerdict = await this.optional(() => this.client.getEnsText({ name, key: "last-verdict" }));
      const resolver = await this.optional(() => this.client.getEnsResolver === undefined ? Promise.resolve(null) : this.client.getEnsResolver({ name }));
      return {
        name, label,
        hederaPubkey: await this.text(name, "hedera-pubkey"),
        hederaAccount: await this.text(name, "hedera-account"),
        vendor: await this.text(name, "vendor"),
        model: await this.text(name, "model"),
        agentContext: await this.text(name, "agent-context"),
        ...(lastVerdict === undefined || lastVerdict === "" ? {} : { lastVerdict }),
        ...(resolver === undefined ? {} : { resolver }),
      };
    }));
    const heartbeats = await this.client.getEnsText({ name: parentName, key: "hcs-heartbeats" });
    return {
      members,
      treasuryAccountId: await this.text(parentName, "hedera-treasury"),
      topics: {
        requests: await this.text(parentName, "hcs-requests"),
        proposals: await this.text(parentName, "hcs-proposals"),
        verdicts: await this.text(parentName, "hcs-verdicts"),
        ...(heartbeats === null || heartbeats === "" ? {} : { heartbeats }),
      },
    };
  }
}
