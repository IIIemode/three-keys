import { AccountId, Client, ContractExecuteTransaction, ContractId, Hbar, PrivateKey, ScheduleCreateTransaction, ScheduleDeleteTransaction, Timestamp, TopicId, TopicMessageSubmitTransaction, TransactionId } from "@hiero-ledger/sdk";
import type { ProposerLedgerPort } from "@three-keys/application";
import { encodeFunctionData } from "viem";
import { routerAbi } from "./scheduleDecoder.js";

export function createTestnetProposerClient(operatorId: string, keyText: string): { client: Client; key: PrivateKey } {
  try {
    const raw = keyText.trim().replace(/^0x/i, "");
    const key = /^[0-9a-f]{64}$/i.test(raw) ? PrivateKey.fromStringECDSA(raw) : PrivateKey.fromStringDer(raw);
    return { client: Client.forTestnet().setOperator(AccountId.fromString(operatorId), key), key };
  } catch { throw new Error("operator key is not a valid ECDSA key"); }
}

export async function scheduleDeleteReceiptStatus(response: { getReceiptQuery(client: Client): { setValidateStatus(validate: boolean): { execute(client: Client): Promise<{ status: { toString(): string } }> } } }, client: Client): Promise<string> {
  return (await response.getReceiptQuery(client).setValidateStatus(false).execute(client)).status.toString();
}

/** Hedera operator adapter. It receives a pre-generated transaction id from the durable use case. */
export class HederaProposerLedger implements ProposerLedgerPort {
  constructor(private readonly client: Client, private readonly operatorId: string, private readonly key: PrivateKey, private readonly routerId: string, private readonly proposalsTopic: string) {}
  newTransactionId(): string { return TransactionId.generate(AccountId.fromString(this.operatorId)).toString(); }
  buildSwapCalldata(input: { amountOutMin: bigint; path: string[]; recipient: string; deadlineSec: bigint }): string {
    return encodeFunctionData({ abi: routerAbi, functionName: "swapExactETHForTokens", args: [input.amountOutMin, input.path as `0x${string}`[], input.recipient as `0x${string}`, input.deadlineSec] });
  }
  async createSwapSchedule(transactionId: string, params: { payerAccountId: string; scheduleMemo: string; expirationSec: bigint; gas: bigint; payableTinybar: bigint; maxTransactionFeeTinybar: bigint; calldata: string }): Promise<{ scheduleId: string }> {
    const inner = new ContractExecuteTransaction().setContractId(ContractId.fromString(this.routerId)).setGas(Number(params.gas)).setPayableAmount(Hbar.fromTinybars(params.payableTinybar.toString())).setFunctionParameters(Buffer.from(params.calldata.slice(2), "hex")).setMaxTransactionFee(Hbar.fromTinybars(params.maxTransactionFeeTinybar.toString()));
    const transaction = new ScheduleCreateTransaction().setScheduledTransaction(inner).setPayerAccountId(AccountId.fromString(params.payerAccountId)).setAdminKey(this.key.publicKey).setScheduleMemo(params.scheduleMemo).setExpirationTime(Timestamp.fromDate(new Date(Number(params.expirationSec) * 1000))).setWaitForExpiry(false).setTransactionId(TransactionId.fromString(transactionId)).setRegenerateTransactionId(false).freezeWith(this.client);
    await transaction.sign(this.key);
    const receipt = await (await transaction.execute(this.client)).getReceipt(this.client);
    if (receipt.status.toString() !== "SUCCESS" || receipt.scheduleId === null) throw new Error(`schedule create receipt ${receipt.status.toString()}`);
    return { scheduleId: receipt.scheduleId.toString() };
  }
  async deleteSchedule(scheduleId: string): Promise<{ status: string }> {
    const transaction = await new ScheduleDeleteTransaction().setScheduleId(scheduleId).freezeWith(this.client);
    await transaction.sign(this.key);
    return { status: await scheduleDeleteReceiptStatus(await transaction.execute(this.client), this.client) };
  }
  async publishProposal(json: string): Promise<void> {
    const transaction = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(this.proposalsTopic)).setMessage(json).freezeWith(this.client);
    await transaction.sign(this.key);
    const status = (await (await transaction.execute(this.client)).getReceipt(this.client)).status.toString();
    if (status !== "SUCCESS") throw new Error(`proposal topic receipt ${status}`);
  }
}
