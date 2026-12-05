// Retry semantics: re-submitting the same signed transaction (same transactionId) must not
// execute twice. Also: a second ScheduleSign by the same agent on an open schedule.
import {
  TransferTransaction, Transaction, TransactionReceiptQuery, TransactionId, AccountId, Hbar,
  ScheduleCreateTransaction, ScheduleSignTransaction, ScheduleDeleteTransaction,
} from "@hiero-ledger/sdk";
import { writeFileSync } from "node:fs";
import { client, agentKeys, loadState, saveState, mirror, mirrorTxId, sleep, bigintJson } from "./lib.mjs";

const { client: c, op } = client();
const keys = await agentKeys();
const T = loadState().treasury;
const N3 = AccountId.fromString("0.0.3");
const N4 = AccountId.fromString("0.0.4");
const log = {};

const balance = async (id) => (await mirror(`/api/v1/accounts/${id}`)).body.balance.balance;
const run = async (f) => { try { return { ok: await f() }; } catch (e) { return { error: e.status?.toString() ?? e.message, kind: e.constructor.name }; } };

async function frozenTransfer(txId, node, memo) {
  const tx = new TransferTransaction()
    .addHbarTransfer(op.id, Hbar.fromTinybars(-10_000_000))
    .addHbarTransfer(T, Hbar.fromTinybars(10_000_000))
    .setTransactionId(txId).setNodeAccountIds([node]).setTransactionMemo(memo)
    .freezeWith(c);
  await tx.signWithOperator(c);
  return tx;
}

// ---- Scenario A: submit, wait for receipt, then re-submit the identical bytes (same node)
// and the same transactionId frozen for another node.
const before = await balance(T);
const idA = TransactionId.generate(op.id);
const txA = await frozenTransfer(idA, N3, "retry-A");
const bytesA = txA.toBytes();
const r1 = await (await txA.execute(c)).getReceipt(c);
log.A = { txId: idA.toString(), first: r1.status.toString() };
log.A.resubmitSameBytesSameNode = await run(async () => {
  const resp = await Transaction.fromBytes(bytesA).execute(c);
  return (await new TransactionReceiptQuery().setTransactionId(resp.transactionId).setValidateStatus(false).execute(c)).status.toString();
});
log.A.sameIdOtherNode = await run(async () => {
  const resp = await (await frozenTransfer(idA, N4, "retry-A")).execute(c);
  return (await new TransactionReceiptQuery().setTransactionId(resp.transactionId).setValidateStatus(false).execute(c)).status.toString();
});

// ---- Scenario B: "timeout" before the receipt - fire to node 3 and immediately to node 4.
const idB = TransactionId.generate(op.id);
const txB3 = await frozenTransfer(idB, N3, "retry-B");
const txB4 = await frozenTransfer(idB, N4, "retry-B");
const [b3, b4] = await Promise.all([run(() => txB3.execute(c).then(() => "accepted")), run(() => txB4.execute(c).then(() => "accepted"))]);
log.B = { txId: idB.toString(), submitNode3: b3, submitNode4: b4 };
const recB = await new TransactionReceiptQuery().setTransactionId(idB).setIncludeDuplicates(true).setValidateStatus(false).execute(c);
log.B.receipt = recB.status.toString();
log.B.duplicateReceipts = recB.duplicates.map((d) => d.status.toString());

await sleep(6000);
const after = await balance(T);
log.treasuryDeltaTinybar = after - before; // expect 2 * 10_000_000
for (const k of ["A", "B"]) {
  const m = await mirror(`/api/v1/transactions/${mirrorTxId(log[k].txId)}`);
  log[k].mirror = (m.body.transactions || []).map((t) => ({ result: t.result, node: t.node, charged_tx_fee: t.charged_tx_fee }));
}

// ---- Scenario C: the same agent signs an open schedule twice (new transactionId each time).
const cr = await (await new ScheduleCreateTransaction()
  .setScheduledTransaction(new TransferTransaction().addHbarTransfer(T, Hbar.fromTinybars(-1)).addHbarTransfer(op.id, Hbar.fromTinybars(1)))
  .setPayerAccountId(AccountId.fromString(T)).setAdminKey(op.key.publicKey).setScheduleMemo(`retry-C-${Date.now()}`)
  .execute(c)).getReceipt(c);
const sid = cr.scheduleId.toString();
const signA = async () => {
  const tx = new ScheduleSignTransaction().setScheduleId(sid).freezeWith(c);
  await tx.sign(keys.A);
  const resp = await tx.execute(c);
  return (await new TransactionReceiptQuery().setTransactionId(resp.transactionId).setValidateStatus(false).execute(c)).status.toString();
};
log.C = { scheduleId: sid, firstSignA: await run(signA), secondSignA: await run(signA) };
log.C.delete = (await (await new ScheduleDeleteTransaction().setScheduleId(sid).execute(c)).getReceipt(c)).status.toString();

saveState({ retry: { scenarioA: log.A.txId, scenarioB: log.B.txId, scenarioCSchedule: sid } });
writeFileSync(new URL("./retry-log.json", import.meta.url), JSON.stringify(log, bigintJson, 2) + "\n");
console.log(JSON.stringify(log, bigintJson, 2));
c.close();
