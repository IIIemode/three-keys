// S2: scheduled ContractExecute on SaucerSwap V1 RouterV3 swapExactETHForTokens HBAR -> USDC,
// payer = treasury, executed by agent signatures A + B; then decode the body from the mirror node.
// Usage: SPIKE_ARM_SIGNING=1 node --env-file=<operator env> s2/run.mjs [amountHbar=2]
import {
  ScheduleCreateTransaction, ScheduleSignTransaction, ContractExecuteTransaction,
  TransactionReceiptQuery, AccountId, ContractId, Hbar, Timestamp,
} from "@hiero-ledger/sdk";
import { encodeFunctionData, decodeFunctionResult, parseAbi } from "viem";
import { writeFileSync } from "node:fs";
import {
  client, agentKeys, loadState, saveState, mirror, pollMirror, mirrorTxId, HASHSCAN, bigintJson,
} from "../s1/lib.mjs";
import { decodeMirrorSchedule, entityIdToLongZero, ROUTER_ABI } from "./decode.mjs";

const ROUTER = "0.0.19264";
const WHBAR_TOKEN = "0.0.15058"; // HTS token used in the path; router.WHBAR() returns the WHBAR *contract* 0.0.15057
const USDC = "0.0.5449";
const SLIPPAGE_BPS = 200n;
// Spike only: this script signs with real agent keys and bypasses the production policy and peg guard
// by design (it measures the network path). It refuses to run unless explicitly armed.
if (process.env.SPIKE_ARM_SIGNING !== "1") throw new Error("spike signs with agent keys and bypasses policy: set SPIKE_ARM_SIGNING=1 to run");
const amountArg = process.argv[2] ?? "2";
if (!/^[0-9]{1,2}(\.[0-9]{1,8})?$/.test(amountArg)) throw new Error("amount must be a decimal HBAR string with at most 8 fraction digits");
const [whole, frac = ""] = amountArg.split(".");
const amountTinybarArg = BigInt(whole) * 100_000_000n + BigInt(frac.padEnd(8, "0"));
if (!(amountTinybarArg > 0n && amountTinybarArg <= 500_000_000n)) throw new Error("amount must be in (0, 5] HBAR");
const amountHbar = amountArg;

const { client: c, op } = client();
const keys = await agentKeys();
const T = loadState().treasury;
const tag = Date.now().toString(36);
const log = { treasury: T, amountHbar };

const routerAddr = entityIdToLongZero(ROUTER);
const path = [entityIdToLongZero(WHBAR_TOKEN), entityIdToLongZero(USDC)];
const treasuryAddr = entityIdToLongZero(T);
const amountIn = amountTinybarArg; // tinybar; WHBAR has 8 decimals

const viewAbi = parseAbi(["function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)"]);
async function contractCall(body) {
  const r = await mirror("/api/v1/contracts/call", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (r.status !== 200) throw new Error(`contracts/call ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.result;
}
async function balances() {
  const a = (await mirror(`/api/v1/accounts/${T}`)).body;
  const usdc = a.balance.tokens.find((t) => t.token_id === USDC)?.balance ?? 0;
  return { tinybar: a.balance.balance, usdc, timestamp: a.balance.timestamp };
}

// ---- 1. quote via router.getAmountsOut on the mirror node (eth_call equivalent, free)
const qData = encodeFunctionData({ abi: viewAbi, functionName: "getAmountsOut", args: [amountIn, path] });
const quote = decodeFunctionResult({ abi: viewAbi, functionName: "getAmountsOut", data: await contractCall({ data: qData, to: routerAddr, block: "latest" }) });
const quotedOut = quote[quote.length - 1];
const amountOutMin = (quotedOut * (10_000n - SLIPPAGE_BPS)) / 10_000n;
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600); // unix seconds
log.quote = { amountIn, quotedOut, amountOutMin, slippageBps: SLIPPAGE_BPS, deadline, source: "mirror POST /api/v1/contracts/call router.getAmountsOut" };

// ---- 2. calldata + gas estimate (mirror estimate=true, from = treasury, value in tinybar)
const data = encodeFunctionData({ abi: ROUTER_ABI, functionName: "swapExactETHForTokens", args: [amountOutMin, path, treasuryAddr, deadline] });
let estimate = null;
try {
  estimate = BigInt(await contractCall({ data, to: routerAddr, from: treasuryAddr, value: Number(amountIn), estimate: true, block: "latest" }));
} catch (e) { log.estimateError = e.message; }
const gas = estimate ? (estimate * 15n) / 10n > 400_000n ? (estimate * 15n) / 10n : 400_000n : 1_000_000n;
log.gas = { estimate, limit: gas };
console.log("quote", quotedOut, "minOut", amountOutMin, "gas est", estimate, "limit", gas);

// ---- 3. ScheduleCreate (operator pays and is admin; treasury pays the inner call)
const before = await balances();
const memo = `s2-swap-${tag}`;
const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
const inner = new ContractExecuteTransaction()
  .setContractId(ContractId.fromString(ROUTER))
  .setGas(Number(gas))
  .setPayableAmount(Hbar.fromTinybars(amountIn.toString()))
  .setFunctionParameters(Buffer.from(data.slice(2), "hex"));
const createResp = await new ScheduleCreateTransaction()
  .setScheduledTransaction(inner)
  .setPayerAccountId(AccountId.fromString(T))
  .setAdminKey(op.key.publicKey)
  .setScheduleMemo(memo)
  .setExpirationTime(Timestamp.fromDate(expiresAt))
  .execute(c);
const createRec = await new TransactionReceiptQuery().setTransactionId(createResp.transactionId).setValidateStatus(false).execute(c);
const sid = createRec.scheduleId?.toString();
log.schedule = { memo, scheduleId: sid, createStatus: createRec.status.toString(), createTx: createResp.transactionId.toString(),
  scheduledTxId: createRec.scheduledTransactionId?.toString(), expiresAt: expiresAt.toISOString() };
console.log("create", log.schedule.createStatus, sid, `${HASHSCAN}/schedule/${sid}`);
if (!sid) throw new Error("schedule not created");

// ---- 4. what a signer sees: decode the body from the mirror node and compare with what we submitted
const view = await pollMirror(`/api/v1/schedules/${sid}`, (b) => !!b.transaction_body);
const decoded = decodeMirrorSchedule(view.body);
const cc = decoded.body.contractCall;
const expected = {
  payerAccountId: T, scheduleMemo: memo, kind: "contractCall", contractId: ROUTER, selector: "0x7ff36ab5",
  functionName: "swapExactETHForTokens", path: path.map((a) => a.toLowerCase()), to: treasuryAddr.toLowerCase(),
  toEntityId: T, payableTinybar: amountIn, amountOutMin, deadline, gas,
  adminKey: op.key.publicKey.toStringRaw(), expirationSeconds: String(Math.floor(expiresAt.getTime() / 1000)),
};
const actual = {
  payerAccountId: decoded.payerAccountId, scheduleMemo: decoded.scheduleMemo, kind: decoded.body.kind,
  contractId: cc?.contractId, selector: cc?.selector, functionName: cc?.functionName, path: cc?.args?.path,
  to: cc?.args?.to, toEntityId: cc?.args?.toEntityId, payableTinybar: cc?.payableTinybar,
  amountOutMin: cc?.args?.amountOutMin, deadline: cc?.args?.deadline, gas: cc?.gas,
  adminKey: decoded.adminKey?.key, expirationSeconds: decoded.expirationTime?.split(".")[0],
};
const fieldCheck = Object.fromEntries(Object.keys(expected).map((k) => [k, JSON.stringify(expected[k], bigintJson) === JSON.stringify(actual[k], bigintJson)]));
log.decoded = decoded;
log.fieldCheck = fieldCheck;
log.decoderPass = Object.values(fieldCheck).every(Boolean);
console.log("decoder field check", fieldCheck, "pass", log.decoderPass);
if (!log.decoderPass) {
  writeFileSync(new URL("./run-log.json", import.meta.url), JSON.stringify(log, bigintJson, 2));
  throw new Error("decoded schedule body differs from what was proposed: refusing to sign");
}

// ---- 5. agent signatures A then B
async function sign(key) {
  const tx = new ScheduleSignTransaction().setScheduleId(sid).freezeWith(c);
  await tx.sign(key);
  const resp = await tx.execute(c);
  const r = await new TransactionReceiptQuery().setTransactionId(resp.transactionId).setValidateStatus(false).execute(c);
  return { status: r.status.toString(), txId: resp.transactionId.toString() };
}
log.signA = await sign(keys.A);
const prefix = (k) => Buffer.from(k.publicKey.toBytesRaw()).toString("base64");
const afterA = await pollMirror(`/api/v1/schedules/${sid}`, (b) => b.signatures.some((g) => g.public_key_prefix === prefix(keys.A)));
log.mirrorAfterA = { executed_timestamp: afterA.body.executed_timestamp, signatures: afterA.body.signatures.length };
const tB = Date.now();
log.signB = await sign(keys.B);
console.log("sign A", log.signA.status, "sign B", log.signB.status);
const afterB = await pollMirror(`/api/v1/schedules/${sid}`, (b) => !!b.executed_timestamp, { timeoutMs: 90000, everyMs: 500 });
log.executedTimestamp = afterB.body.executed_timestamp;
log.signBToMirrorExecutedMs = Date.now() - tB;

// ---- 6. inner CONTRACTCALL outcome on the mirror node
const sched = await pollMirror(`/api/v1/transactions/${mirrorTxId(log.schedule.scheduledTxId)}?scheduled=true`, (b) => b.transactions?.length > 0);
const t = sched.body.transactions[0];
log.innerTx = { name: t.name, result: t.result, scheduled: t.scheduled, consensus_timestamp: t.consensus_timestamp,
  charged_tx_fee: t.charged_tx_fee, transfers: t.transfers, token_transfers: t.token_transfers };
const cr = await pollMirror(`/api/v1/contracts/results/${t.transaction_hash ? Buffer.from(t.transaction_hash, "base64").toString("hex").slice(0, 64) : ""}`,
  (b) => !!b.result, { timeoutMs: 30000 }).catch(() => null);
const cr2 = cr ?? await pollMirror(`/api/v1/contracts/${ROUTER}/results/${t.consensus_timestamp}`, (b) => !!b.result, { timeoutMs: 30000 });
const res = cr2.body;
log.contractResult = { result: res.result, status: res.status, error_message: res.error_message, gas_used: res.gas_used,
  gas_limit: res.gas_limit, gas_consumed: res.gas_consumed, amount: res.amount, from: res.from, to: res.to,
  function_parameters_match: res.function_parameters === data };
console.log("inner", t.name, t.result, "contract result", res.result, "gas used", res.gas_used, "/", res.gas_limit);

await new Promise((r) => setTimeout(r, 4000));
const after = await balances();
log.balances = { before, after, usdcDelta: after.usdc - before.usdc, tinybarDelta: after.tinybar - before.tinybar };
log.pass = t.result === "SUCCESS" && after.usdc > before.usdc && log.decoderPass;
console.log("USDC delta", log.balances.usdcDelta, "tinybar delta", log.balances.tinybarDelta, "PASS", log.pass);

saveState({ s2: { schedule: sid, createTx: log.schedule.createTx, scheduledTx: log.schedule.scheduledTxId,
  signA: log.signA.txId, signB: log.signB.txId, innerResult: t.result, usdcDelta: log.balances.usdcDelta } });
writeFileSync(new URL("./run-log.json", import.meta.url), JSON.stringify(log, bigintJson, 2) + "\n");
c.close();
