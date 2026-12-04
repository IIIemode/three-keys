import { AccountCreateTransaction, AccountId, Client, Hbar, PrivateKey, PublicKey } from "@hiero-ledger/sdk";
import { ServiceError, type SponsorLedgerPort } from "@three-keys/application";

/**
 * Creates a visitor account funded by the web sponsor. The account key is the visitor's own, with no alias:
 * an alias would need the visitor's signature at creation. The sponsor key is loaded per call by the caller.
 */
export class HederaSponsorLedger implements SponsorLedgerPort {
  constructor(private readonly deps: { sponsorAccountId: string; loadKey: () => Promise<string>; initialHbar: string; client?: () => Client }) {}

  async createVisitor(publicKey: string): Promise<string> {
    const client = (this.deps.client ?? Client.forTestnet)().setOperator(AccountId.fromString(this.deps.sponsorAccountId), PrivateKey.fromStringECDSA(await this.deps.loadKey()));
    try {
      const response = await new AccountCreateTransaction().setKeyWithoutAlias(PublicKey.fromStringECDSA(publicKey)).setInitialBalance(Hbar.fromString(this.deps.initialHbar)).setAccountMemo("three-keys visitor").setMaxAttempts(3).execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.status.toString() !== "SUCCESS" || receipt.accountId === null) throw new ServiceError("account creation failed", 503);
      return receipt.accountId.toString();
    } finally { client.close(); }
  }
}
