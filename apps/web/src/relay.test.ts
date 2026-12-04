import { AccountId, Client, PrivateKey, Timestamp, TopicId, TopicMessageSubmitTransaction, TransactionId } from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { validateRelay } from "./main.js";

const pitch = JSON.stringify({ pitchId: "pitch-abcdefgh", action: { kind: "swap", to: "USDC", amountTinybar: "100000000" }, thesis: "test" });

describe("relay body validation", () => {
  it("accepts a real three-node SDK freeze after normalizing only nodeAccountID", async () => {
    const tx = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString("0.0.7")).setMessage(pitch).setTransactionId(TransactionId.withValidStart(AccountId.fromString("0.0.8"), Timestamp.fromDate(new Date()))).setNodeAccountIds([AccountId.fromString("0.0.3"), AccountId.fromString("0.0.4"), AccountId.fromString("0.0.5")]).freezeWith(Client.forTestnet());
    await tx.sign(PrivateKey.generateECDSA());
    expect(validateRelay(tx.toBytes(), "0.0.7", 100_000_000n, 200_000_000n).payer).toBe("0.0.8");
  });
});
