import type { CommitteeMember, NameServicePort } from "@three-keys/application";
import { createPublicClient, http, type PublicClient } from "viem";
import { sepolia } from "viem/chains";

type Client = Pick<PublicClient, "getEnsText"> & { getEnsAddress?: PublicClient["getEnsAddress"] };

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

  async readCommittee(parentName: string): Promise<{ members: CommitteeMember[]; treasuryAccountId: string; topics: { requests: string; proposals: string; verdicts: string; heartbeats?: string } }> {
    const labels = (await this.text(parentName, "committee")).split(",").map((label) => label.trim()).filter(Boolean);
    const members = await Promise.all(labels.map(async (label) => {
      const name = `${label}.${parentName}`;
      const lastVerdict = await this.client.getEnsText({ name, key: "last-verdict" });
      const resolver = this.client.getEnsAddress === undefined ? null : await this.client.getEnsAddress({ name });
      return {
        name, label,
        hederaPubkey: await this.text(name, "hedera-pubkey"),
        hederaAccount: await this.text(name, "hedera-account"),
        vendor: await this.text(name, "vendor"),
        model: await this.text(name, "model"),
        agentContext: await this.text(name, "agent-context"),
        ...(lastVerdict === null || lastVerdict === "" ? {} : { lastVerdict }),
        ...(resolver === null ? {} : { resolver }),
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
