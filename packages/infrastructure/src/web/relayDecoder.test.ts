import { createRequire } from "node:module";
import { afterAll, describe, expect, it } from "vitest";
import { AccountId, Client, Hbar, PrivateKey, Timestamp, TopicId, TopicMessageSubmitTransaction, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { ServiceError } from "@three-keys/application";
import { relayClient } from "./relayLedger.js";
import { SdkRelayDecoder } from "./relayDecoder.js";

const requireFromSdk = createRequire(createRequire(import.meta.url).resolve("@hiero-ledger/sdk"));
const { proto } = requireFromSdk("@hiero-ledger/proto") as { proto: any };
const client = Client.forTestnet(); const key = PrivateKey.generateECDSA(); const nodes = (ids: string[]) => ids.map((id) => AccountId.fromString(id));
afterAll(() => client.close());

const pitch = JSON.stringify({ pitchId: "pitch-abcdefgh", action: { kind: "swap", to: "USDC", amountTinybar: "100000000" }, thesis: "test" });
const validStart = Timestamp.fromDate(new Date(1_800_000_000_000));
async function hcs(message = pitch, ids = ["0.0.3", "0.0.4", "0.0.5"], payer = "0.0.8", start = validStart): Promise<Uint8Array> {
  const tx = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString("0.0.7")).setMessage(message).setTransactionId(TransactionId.withValidStart(AccountId.fromString(payer), start)).setNodeAccountIds(nodes(ids)).freezeWith(client);
  await tx.sign(key); return tx.toBytes();
}
/** Decode the signed list, let the test edit the entries, and encode it again. */
function edit(bytes: Uint8Array, change: (entries: Array<{ body: any; signed: any }>) => void): Uint8Array {
  const list = proto.TransactionList.decode(bytes);
  const entries = list.transactionList.map((item: any) => { const signed = proto.SignedTransaction.decode(item.signedTransactionBytes); return { signed, body: proto.TransactionBody.decode(signed.bodyBytes) }; });
  change(entries);
  return proto.TransactionList.encode({ transactionList: entries.map((entry: any) => ({ signedTransactionBytes: proto.SignedTransaction.encode({ ...entry.signed, bodyBytes: proto.TransactionBody.encode(entry.body).finish() }).finish() })) }).finish();
}
const decoder = new SdkRelayDecoder();
const refusal = (bytes: Uint8Array): string => { try { decoder.decode(bytes); } catch (error) { expect(error).toBeInstanceOf(ServiceError); expect((error as ServiceError).status).toBe(400); return (error as ServiceError).message; } return "accepted"; };

describe("SdkRelayDecoder on real SDK bytes", () => {
  it("accepts a legitimate three-node freeze and reads topic, message, payer and transaction id", async () => {
    const decoded = decoder.decode(await hcs());
    expect(decoded).toMatchObject({ topicId: "0.0.7", payer: "0.0.8", chunked: false, transactionId: "0.0.8@1800000000.000000000" }); expect(new TextDecoder().decode(decoded.message)).toBe(pitch);
  });
  it("rejects a list in which one node's body carries a different message", async () => {
    const swapped = edit(await hcs(), (entries) => { entries[1]!.body.consensusSubmitMessage.message = new TextEncoder().encode(pitch.replace("test", "evil")); });
    expect(refusal(swapped)).toBe("node transaction bodies differ");
  });
  it("rejects a list whose entries belong to different transactions", async () => {
    const mixed = edit(await hcs(), (entries) => { entries[2]!.body.transactionID.transactionValidStart.nanos = 7; });
    expect(refusal(mixed)).toBe("node transaction bodies differ");
  });
  it("rejects a list that targets more than three nodes", async () => {
    expect(refusal(await hcs(pitch, ["0.0.3", "0.0.4", "0.0.5", "0.0.6"]))).toBe("invalid node transaction list");
  });
  it("rejects a transfer that is not an HCS message", async () => {
    const tx = await new TransferTransaction().addHbarTransfer("0.0.8", Hbar.fromTinybars(-1)).addHbarTransfer("0.0.9", Hbar.fromTinybars(1)).setTransactionId(TransactionId.withValidStart(AccountId.fromString("0.0.8"), validStart)).setNodeAccountIds(nodes(["0.0.3"])).freezeWith(client);
    await tx.sign(key); expect(refusal(tx.toBytes())).toBe("transaction is not an HCS message");
  });
  it("marks a message that is one chunk of several as chunked", async () => {
    const chunked = edit(await hcs(), (entries) => { for (const entry of entries) { entry.body.consensusSubmitMessage.chunkInfo.total = 2; entry.body.consensusSubmitMessage.chunkInfo.number = 1; } });
    expect(decoder.decode(chunked).chunked).toBe(true);
  });
  it("rejects bytes that are not a transaction list", () => {
    expect(refusal(new Uint8Array([0xff, 0xff, 0xff]))).toBe("transaction bytes are invalid"); expect(refusal(new Uint8Array())).toBe("invalid node transaction list");
  });
});

describe("relay client", () => {
  it("has no operator, so it can neither sign nor pay for anything", () => {
    const relay = relayClient(); expect(relay.operatorAccountId).toBeNull(); expect(relay.operatorPublicKey).toBeNull(); relay.close();
  });
});
