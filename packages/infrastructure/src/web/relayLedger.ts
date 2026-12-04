import { Client, Transaction, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { ServiceError, type RelayLedgerPort } from "@three-keys/application";

/** A relay has no operator and therefore cannot add a signature, pay for, or mutate visitor bytes. */
export function relayClient(): Client { return Client.forTestnet(); }

/** Submits already signed bytes unchanged and waits for a SUCCESS receipt. */
export class HederaRelayLedger implements RelayLedgerPort {
  constructor(private readonly client: Client = relayClient()) {}

  async submit(bytes: Uint8Array): Promise<{ transactionId: string; sequence: number }> {
    const transaction = Transaction.fromBytes(bytes);
    if (!(transaction instanceof TopicMessageSubmitTransaction)) throw new ServiceError("transaction is not an HCS message", 400);
    transaction.setMaxAttempts(3);
    const response = await transaction.execute(this.client);
    const receipt = await response.getReceipt(this.client);
    if (receipt.status.toString() !== "SUCCESS" || receipt.topicSequenceNumber === null) throw new ServiceError("relay receipt was not SUCCESS", 503);
    return { transactionId: response.transactionId.toString(), sequence: Number(receipt.topicSequenceNumber) };
  }
}
