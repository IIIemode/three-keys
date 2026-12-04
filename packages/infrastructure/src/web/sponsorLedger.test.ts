import { AccountCreateTransaction, AccountId, PrivateKey } from "@hiero-ledger/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HederaSponsorLedger } from "./sponsorLedger.js";

const SPONSOR = "0.0.11724508";
const KEY = PrivateKey.generateECDSA().publicKey.toStringRaw();
const fakeClient = () => { const client = { setOperator: () => client, close: () => undefined }; return client as never; };
const ledger = () => new HederaSponsorLedger({ sponsorAccountId: SPONSOR, loadKey: async () => PrivateKey.generateECDSA().toStringRaw(), initialHbar: "0.2", client: fakeClient });

describe("HederaSponsorLedger", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("makes a fresh transaction id for the sponsor before anything is sent", () => {
    const first = ledger().newTransactionId(); const second = ledger().newTransactionId();
    expect(first).toMatch(new RegExp(`^${SPONSOR.replace(/\./g, "\\.")}@\\d+\\.\\d+$`)); expect(second).not.toBe(first);
  });

  it("sends the creation under exactly the id it was given, valid for 120 seconds", async () => {
    const sent: AccountCreateTransaction[] = [];
    vi.spyOn(AccountCreateTransaction.prototype, "execute").mockImplementation(async function (this: AccountCreateTransaction) {
      sent.push(this); return { getReceipt: async () => ({ status: { toString: () => "SUCCESS" }, accountId: AccountId.fromString("0.0.5") }) } as never;
    });
    const transactionId = ledger().newTransactionId();
    await expect(ledger().createVisitor(KEY, transactionId)).resolves.toBe("0.0.5");
    expect(sent).toHaveLength(1); expect(sent[0]!.transactionId!.toString()).toBe(transactionId); expect(sent[0]!.transactionValidDuration).toBe(120);
  });
});
