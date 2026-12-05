// S1 run: scheduled HBAR transfer from the treasury executes on the 2nd agent signature;
// another schedule is deleted with the admin key. Records mirror views and edge-case statuses.
import {
  ScheduleCreateTransaction, ScheduleSignTransaction, ScheduleDeleteTransaction,
  TransferTransaction, TransactionReceiptQuery, Hbar, AccountId,
} from "@hiero-ledger/sdk";
import { writeFileSync } from "node:fs";
import {
  client, agentKeys, loadState, saveState, mirror, pollMirror, mirrorTxId, HASHSCAN, bigintJson,
} from "./lib.mjs";

const { client: c, op } = client();
const keys = await agentKeys();
const state = loadState();
const T = state.treasury;
const log = { treasury: T };
const tag = Date.now().toString(36);

/** Run a tx; never throws; returns {status, phase, receipt?}. */
async function attempt(build) {
  try {
    const resp = await build();
    const receipt = await new TransactionReceiptQuery()
      .setTransactionId(resp.transactionId).setValidateStatus(false).execute(c);
    return { phase: "receipt", status: receipt.status.toString(), receipt, txId: resp.transactionId.toString() };
  } catch (e) {
    return { phase: "precheck/error", status: e.status?.toString() ?? e.message };
  }
}

function transferBody(memo) {
  return new TransferTransaction()
    .addHbarTransfer(T, new Hbar(-1))
    .addHbarTransfer(op.id, new Hbar(1))
    .setTransactionMemo(memo);
}

async function createSchedule(scheduleMemo, innerMemo) {
  return attempt(() => new ScheduleCreateTransaction()
    .setScheduledTransaction(transferBody(innerMemo))
    .setPayerAccountId(AccountId.fromString(T))
    .setAdminKey(op.key.publicKey)
    .setScheduleMemo(scheduleMemo)
    .execute(c));
}

const sign = (scheduleId, key) => attempt(async () => {
  const tx = new ScheduleSignTransaction().setScheduleId(scheduleId).freezeWith(c);
  await tx.sign(key);
  return tx.execute(c);
});

const who = Object.fromEntries([["A", keys.A], ["B", keys.B], ["C", keys.C], ["operator", op.key]]
  .map(([n, k]) => [Buffer.from(k.publicKey.toBytesRaw()).toString("base64"), n]));
const pick = (s) => ({
  schedule_id: s.schedule_id, memo: s.memo, payer_account_id: s.payer_account_id,
  creator_account_id: s.creator_account_id, executed_timestamp: s.executed_timestamp,
  deleted: s.deleted, expiration_time: s.expiration_time, wait_for_expiry: s.wait_for_expiry,
  consensus_timestamp: s.consensus_timestamp, admin_key: s.admin_key?._type,
  signatures: (s.signatures || []).map((g) => ({ who: who[g.public_key_prefix] ?? "unknown", public_key_prefix: g.public_key_prefix, type: g.type, consensus_timestamp: g.consensus_timestamp })),
});

// ---- 1. schedule #1: transfer 1 HBAR treasury -> operator
const memo1 = `s1-transfer-${tag}`;
const t0 = Date.now();
const cr1 = await createSchedule(memo1, `inner-${tag}`);
if (!cr1.receipt) { console.log("create #1 failed", cr1); process.exit(1); }
const sid1 = cr1.receipt.scheduleId.toString();
log.schedule1 = { memo: memo1, createStatus: cr1.status, createTx: cr1.txId, scheduleId: sid1,
  scheduledTxId: cr1.receipt.scheduledTransactionId?.toString() };
console.log("create #1", cr1.status, sid1, `${HASHSCAN}/schedule/${sid1}`);
const created = await pollMirror(`/api/v1/schedules/${sid1}`, () => true);
log.schedule1.mirrorAfterCreate = pick(created.body);
log.schedule1.mirrorCreateLagMs = Date.now() - t0;

// ---- 2. sign A -> not executed
const sA = await sign(sid1, keys.A);
log.schedule1.signA = { status: sA.status, txId: sA.txId, scheduledTxIdInReceipt: sA.receipt?.scheduledTransactionId?.toString() ?? null };
console.log("sign A", sA.status);
// The mirror signature list also contains the operator's key (it signs ScheduleCreate and pays
// every ScheduleSign), so wait for agent A's key prefix specifically.
const prefixA = Buffer.from(keys.A.publicKey.toBytesRaw()).toString("base64");
const afterA = await pollMirror(`/api/v1/schedules/${sid1}`, (b) => (b.signatures || []).some((g) => g.public_key_prefix === prefixA));
log.schedule1.mirrorAfterA = pick(afterA.body);

// ---- 3. sign B -> executes
const tB = Date.now();
const sB = await sign(sid1, keys.B);
log.schedule1.signB = { status: sB.status, txId: sB.txId, scheduledTxIdInReceipt: sB.receipt?.scheduledTransactionId?.toString() ?? null };
console.log("sign B", sB.status);
const afterB = await pollMirror(`/api/v1/schedules/${sid1}`, (b) => !!b.executed_timestamp, { timeoutMs: 90000, everyMs: 500 });
log.schedule1.mirrorAfterB = pick(afterB.body);
log.schedule1.latencyMs = { signBSubmitToMirrorExecuted: Date.now() - tB, createSubmitToMirrorExecuted: Date.now() - t0 };

// executed inner transaction on the mirror
const sched = await pollMirror(`/api/v1/transactions/${mirrorTxId(cr1.receipt.scheduledTransactionId)}?scheduled=true`,
  (b) => b.transactions?.length > 0);
const inner = sched.body.transactions[0];
log.schedule1.innerTx = { name: inner.name, result: inner.result, scheduled: inner.scheduled,
  consensus_timestamp: inner.consensus_timestamp, charged_tx_fee: inner.charged_tx_fee,
  payer: inner.transaction_id.split("-")[0], transfers: inner.transfers };
console.log("inner", inner.name, inner.result);

// ---- 4. sign C after execution
const sC = await sign(sid1, keys.C);
log.schedule1.signCAfterExecution = { status: sC.status, phase: sC.phase };
console.log("sign C after exec", sC.phase, sC.status);

// ---- 5. identical ScheduleCreate of the executed schedule
const dupExec = await createSchedule(memo1, `inner-${tag}`);
log.schedule1.identicalCreateAfterExecution = { status: dupExec.status, phase: dupExec.phase,
  scheduleId: dupExec.receipt?.scheduleId?.toString() ?? null };
console.log("identical create after exec", dupExec.status, log.schedule1.identicalCreateAfterExecution.scheduleId);

// ---- 6. schedule #2 (open), identical create, then delete with admin key
const memo2 = `s1-delete-${tag}`;
const cr2 = await createSchedule(memo2, `inner2-${tag}`);
const sid2 = cr2.receipt.scheduleId.toString();
log.schedule2 = { memo: memo2, createStatus: cr2.status, createTx: cr2.txId, scheduleId: sid2 };
console.log("create #2", cr2.status, sid2);
const dup = await createSchedule(memo2, `inner2-${tag}`);
log.schedule2.identicalCreateWhileOpen = { status: dup.status, phase: dup.phase,
  scheduleIdInReceipt: dup.receipt?.scheduleId?.toString() ?? null };
console.log("identical create while open", dup.status, log.schedule2.identicalCreateWhileOpen.scheduleIdInReceipt);
const sA2 = await sign(sid2, keys.A); // one vote, then rejection
log.schedule2.signA = sA2.status;
const del = await attempt(() => new ScheduleDeleteTransaction().setScheduleId(sid2).execute(c)); // operator = admin key
log.schedule2.delete = { status: del.status, txId: del.txId };
console.log("delete #2", del.status);
const afterDel = await pollMirror(`/api/v1/schedules/${sid2}`, (b) => b.deleted === true);
log.schedule2.mirrorAfterDelete = pick(afterDel.body);
const sB2 = await sign(sid2, keys.B);
log.schedule2.signBAfterDelete = { status: sB2.status, phase: sB2.phase };
console.log("sign B after delete", sB2.status);

// cleanup: the identical-after-execution create (if it made a new schedule) is deleted too
const extra = log.schedule1.identicalCreateAfterExecution.scheduleId;
if (extra && extra !== sid1) {
  const d = await attempt(() => new ScheduleDeleteTransaction().setScheduleId(extra).execute(c));
  log.schedule1.identicalCreateAfterExecution.cleanupDelete = d.status;
}

saveState({ s1: { schedule1: sid1, schedule1Create: cr1.txId, schedule1ScheduledTx: log.schedule1.scheduledTxId,
  schedule1SignA: sA.txId, schedule1SignB: sB.txId, schedule2Deleted: sid2, schedule2Delete: del.txId } });
writeFileSync(new URL("./run-log.json", import.meta.url), JSON.stringify(log, bigintJson, 2) + "\n");
console.log(JSON.stringify(log, bigintJson, 2));
c.close();
