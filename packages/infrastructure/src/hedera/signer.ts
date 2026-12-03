import { AccountId, Client, PrivateKey, ScheduleId, ScheduleSignTransaction } from "@hiero-ledger/sdk";
import type { SignerPort } from "@three-keys/application";

export function signerStatusMeansSigned(status: string): boolean {
  return status === "SUCCESS" || status === "NO_NEW_VALID_SIGNATURES" || status === "SCHEDULE_ALREADY_EXECUTED";
}

export async function receiptStatusWithoutValidation(response: { getReceiptQuery(client: Client): { setValidateStatus(validate: boolean): { execute(client: Client): Promise<{ status: { toString(): string } }> } } }, client: Client): Promise<string> {
  return (await response.getReceiptQuery(client).setValidateStatus(false).execute(client)).status.toString();
}

/** Parses externally loaded key text; this adapter deliberately performs no file I/O. */
export function createTestnetAgentClient(feeAccountId: string, keyText: string): { client: Client; key: PrivateKey } {
  try {
    const raw = keyText.trim().replace(/^0x/i, "");
    const key = /^[0-9a-f]{64}$/i.test(raw) ? PrivateKey.fromStringECDSA(raw) : PrivateKey.fromStringDer(raw);
    return { client: Client.forTestnet().setOperator(AccountId.fromString(feeAccountId), key), key };
  } catch {
    throw new Error("agent key file is not a valid ECDSA key");
  }
}

/** Signs once with this worker's own fee account and key; key material is injected, never read. */
export class HederaScheduleSigner implements SignerPort {
  private readonly client: Client;
  constructor(networkClient: Client, feeAccountId: string, private readonly key: PrivateKey) {
    this.client = networkClient.setOperator(AccountId.fromString(feeAccountId), key);
  }
  async scheduleSign(scheduleId: string): Promise<{ status: string }> {
    const tx = await new ScheduleSignTransaction().setScheduleId(ScheduleId.fromString(scheduleId)).freezeWith(this.client);
    await tx.sign(this.key);
    const response = await tx.execute(this.client);
    return { status: await receiptStatusWithoutValidation(response, this.client) };
  }
}
