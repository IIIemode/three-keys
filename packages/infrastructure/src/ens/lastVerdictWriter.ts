import { bytesToHex, createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { packetToBytes } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const abi = parseAbi(["function setText(bytes name, string key, string value)"]);
const retryable = /nonce too low|already known|replacement transaction underpriced/i;

export type LastVerdictWriter = { write(value: string): Promise<void> };
type PublicClient = { getEnsResolver(input: { name: string }): Promise<`0x${string}` | null>; waitForTransactionReceipt(input: { hash: `0x${string}`; timeout: number }): Promise<{ status: string }> };
type WalletClient = { writeContract(input: { address: `0x${string}`; abi: typeof abi; functionName: "setText"; args: [`0x${string}`, string, string] }): Promise<`0x${string}`> };

/** Writes only the worker's own `last-verdict` record. The resolver is always discovered from ENS. */
export class EnsLastVerdictWriter implements LastVerdictWriter {
  private resolver: `0x${string}` | null | undefined;
  private readonly name: string;
  constructor(agent: string, parentName: string, keyText: string, rpcUrl: string, private readonly clients?: { public: PublicClient; wallet: WalletClient }, private readonly sleep: (ms: number) => Promise<void> = async (ms) => { await new Promise((resolve) => setTimeout(resolve, ms)); }) {
    this.name = `${agent}.${parentName}`;
    if (!/^(?:0x)?[0-9a-f]{64}$/i.test(keyText.trim())) throw new Error("Sepolia key is malformed");
    if (clients === undefined) {
      const account = privateKeyToAccount((keyText.trim().startsWith("0x") ? keyText.trim() : `0x${keyText.trim()}`) as `0x${string}`);
      const transport = http(rpcUrl);
      this.clients = { public: createPublicClient({ chain: sepolia, transport }) as unknown as PublicClient, wallet: createWalletClient({ account, chain: sepolia, transport }) as unknown as WalletClient };
    }
  }
  async resolve(): Promise<void> {
    const resolver = await this.clients!.public.getEnsResolver({ name: this.name });
    if (resolver === null) throw new Error(`ENS resolver missing for ${this.name}`);
    this.resolver = resolver;
  }
  async write(value: string): Promise<void> {
    if (this.resolver === undefined) await this.resolve();
    if (typeof this.resolver !== "string") throw new Error(`ENS resolver missing for ${this.name}`);
    const resolver = this.resolver;
    const dns = bytesToHex(packetToBytes(this.name));
    let hash: `0x${string}` | undefined;
    for (let attempt = 1; attempt <= 3 && hash === undefined; attempt += 1) {
      try { hash = await this.clients!.wallet.writeContract({ address: resolver, abi, functionName: "setText", args: [dns, "last-verdict", value] }); }
      catch (error) { if (!retryable.test(String(error)) || attempt === 3) throw error; await this.sleep(8_000); }
    }
    const receipt = await this.clients!.public.waitForTransactionReceipt({ hash: hash!, timeout: 120_000 });
    if (receipt.status !== "success") throw new Error("last-verdict write reverted");
  }
}
