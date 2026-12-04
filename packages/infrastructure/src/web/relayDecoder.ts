import { createRequire } from "node:module";
import { ServiceError, type DecodedRelay, type RelayDecoderPort } from "@three-keys/application";

const requireFromSdk = createRequire(createRequire(import.meta.url).resolve("@hiero-ledger/sdk"));
const { proto } = requireFromSdk("@hiero-ledger/proto") as { proto: { TransactionList: { decode(bytes: Uint8Array): any }; SignedTransaction: { decode(bytes: Uint8Array): any }; TransactionBody: { decode(bytes: Uint8Array): any; encode(body: any): { finish(): Uint8Array } } } };

const MAX_NODES = 3;
const reject = (message: string): ServiceError => new ServiceError(message, 400);
const same = (one: Uint8Array, two: Uint8Array): boolean => one.byteLength === two.byteLength && one.every((value, index) => value === two[index]);

type Entity = { shardNum?: unknown; realmNum?: unknown; accountNum?: unknown; topicNum?: unknown };
function entityText(entity: Entity | null | undefined, field: "accountNum" | "topicNum", what: string): string {
  const num = entity?.[field];
  if (entity === undefined || entity === null || num === undefined || num === null) throw reject(`${what} is missing`);
  return `${String(entity.shardNum ?? 0)}.${String(entity.realmNum ?? 0)}.${String(num)}`;
}

/**
 * Reads the signed bytes a browser produced. Hedera freezes one signed body per node; nodeAccountID is the only
 * permitted difference between them, so every body is re-encoded without it and compared.
 */
export class SdkRelayDecoder implements RelayDecoderPort {
  decode(bytes: Uint8Array): DecodedRelay {
    let entries: Array<{ signedTransactionBytes?: Uint8Array }>;
    try { entries = proto.TransactionList.decode(bytes).transactionList; } catch { throw reject("transaction bytes are invalid"); }
    if (entries.length < 1 || entries.length > MAX_NODES) throw reject("invalid node transaction list");
    const bodies = entries.map((entry) => {
      if (entry.signedTransactionBytes === undefined || entry.signedTransactionBytes.byteLength === 0) throw reject("transaction body is missing");
      let body: any;
      try { body = proto.TransactionBody.decode(proto.SignedTransaction.decode(entry.signedTransactionBytes).bodyBytes); } catch { throw reject("transaction body is invalid"); }
      const id = body.transactionID;
      if (id === null || id === undefined || id.transactionValidStart === null || id.transactionValidStart === undefined) throw reject("transaction ID is missing");
      const transactionId = `${entityText(id.accountID, "accountNum", "transaction ID")}@${String(id.transactionValidStart.seconds)}.${String(id.transactionValidStart.nanos).padStart(9, "0")}`;
      body.nodeAccountID = null;
      return { body, transactionId, canonical: proto.TransactionBody.encode(body).finish() };
    });
    const first = bodies[0]!;
    if (!bodies.every((item) => same(item.canonical, first.canonical))) throw reject("node transaction bodies differ");
    const submit = first.body.consensusSubmitMessage;
    if (submit === null || submit === undefined) throw reject("transaction is not an HCS message");
    const chunk = submit.chunkInfo;
    return {
      topicId: entityText(submit.topicID, "topicNum", "topic"), message: submit.message instanceof Uint8Array ? submit.message : new Uint8Array(),
      chunked: chunk !== null && chunk !== undefined && (Number(chunk.total) > 1 || Number(chunk.number) > 1), payer: first.transactionId.split("@")[0]!, transactionId: first.transactionId,
    };
  }
}
