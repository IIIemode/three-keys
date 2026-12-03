import { Client, PrivateKey, TopicId, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import type { VerdictTopicPort } from "@three-keys/application";
import { canonicalVerdictPayload, envelopeFits, type VerdictPayload } from "@three-keys/domain";

export function verdictReceiptIsSuccess(status: string): boolean { return status === "SUCCESS"; }

/** Publishes a signed, canonical verdict and waits for a successful receipt. */
export class HederaVerdictTopic implements VerdictTopicPort {
  constructor(private readonly client: Client, private readonly topicId: string, private readonly key: PrivateKey) {}
  async publish(payload: VerdictPayload): Promise<void> {
    const payloadJson = canonicalVerdictPayload(payload);
    const signatureHex = Buffer.from(this.key.sign(new TextEncoder().encode(payloadJson))).toString("hex");
    if (!envelopeFits(payloadJson, signatureHex)) throw new Error("verdict envelope exceeds HCS message limit");
    const message = `{"payload":${payloadJson},"sig":"${signatureHex}"}`;
    const tx = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(this.topicId)).setMessage(message).freezeWith(this.client);
    await tx.sign(this.key);
    const receipt = await (await tx.execute(this.client)).getReceipt(this.client);
    if (!verdictReceiptIsSuccess(receipt.status.toString())) throw new Error(`verdict topic receipt ${receipt.status.toString()}`);
  }
}
