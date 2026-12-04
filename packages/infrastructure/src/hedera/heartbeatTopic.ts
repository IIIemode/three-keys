import { Client, PrivateKey, TopicId, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { canonicalHeartbeatPayload, type HeartbeatPayload } from "@three-keys/domain";

export type HeartbeatSubmitter = (message: string) => Promise<string>;
export type HeartbeatClock = { nowMs(): number };

/** Publishes an independently signed liveness heartbeat; it is never mirrored to ENS. */
export class HederaHeartbeatTopic {
  constructor(private readonly client: Client, private readonly topicId: string, private readonly key: PrivateKey, private readonly label: string, private readonly clock: HeartbeatClock, private readonly submit?: HeartbeatSubmitter) {}

  private async submitMessage(message: string): Promise<string> {
    if (this.submit !== undefined) return this.submit(message);
    const tx = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(this.topicId)).setMessage(message).freezeWith(this.client);
    await tx.sign(this.key);
    return (await (await tx.execute(this.client)).getReceipt(this.client)).status.toString();
  }

  async beat(): Promise<void> {
    const payload: HeartbeatPayload = { kind: "heartbeat", agent: this.label, atMs: this.clock.nowMs() };
    const payloadJson = canonicalHeartbeatPayload(payload);
    const signatureHex = Buffer.from(this.key.sign(new TextEncoder().encode(payloadJson))).toString("hex");
    const message = `{"payload":${payloadJson},"sig":"${signatureHex}"}`;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const status = await Promise.race([
        this.submitMessage(message),
        new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(new Error("heartbeat topic timed out")), 20_000); }),
      ]);
      if (status !== "SUCCESS") throw new Error(`heartbeat topic receipt ${status}`);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }
}
