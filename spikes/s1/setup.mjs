// S1 setup: agent keys, treasury with ThresholdKey(2,[A,B,C]), USDC + SAUCE association.
// Idempotent: reuses keys and the treasury recorded in state.json.
import {
  AccountCreateTransaction, TokenAssociateTransaction, KeyList, Hbar,
} from "@hiero-ledger/sdk";
import { client, agentKeys, loadState, saveState, HASHSCAN, mirror } from "./lib.mjs";

const USDC = "0.0.5449";
const SAUCE = "0.0.1183558";

const { client: c, op } = client();
const evmOk = op.key.publicKey.toEvmAddress().toLowerCase() === (process.env.HEDERA_EVM_ADDRESS || "").toLowerCase().replace(/^0x/, "");
console.log("operator", op.id.toString(), "evm address matches env:", evmOk);

const keys = await agentKeys();
const pubs = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.publicKey.toStringRaw()]));
console.log("agent public keys (compressed secp256k1):", pubs);

let state = loadState();
if (!state.treasury) {
  const threshold = new KeyList([keys.A.publicKey, keys.B.publicKey, keys.C.publicKey], 2);
  const tx = await new AccountCreateTransaction()
    .setKeyWithoutAlias(threshold)
    .setInitialBalance(new Hbar(100))
    .setMaxAutomaticTokenAssociations(-1)
    .setAccountMemo("three-keys treasury (spike)")
    .execute(c);
  const rec = await tx.getRecord(c);
  state = saveState({
    agentPublicKeys: pubs,
    treasury: rec.receipt.accountId.toString(),
    treasuryCreateTx: tx.transactionId.toString(),
    treasuryCreateFeeHbar: rec.transactionFee.toString(),
  });
  console.log("treasury created", state.treasury, `${HASHSCAN}/account/${state.treasury}`, "fee", state.treasuryCreateFeeHbar);
} else {
  console.log("treasury reused", state.treasury);
}

if (!state.associateTx) {
  const tx = await new TokenAssociateTransaction()
    .setAccountId(state.treasury)
    .setTokenIds([USDC, SAUCE])
    .freezeWith(c);
  await tx.sign(keys.A);
  await tx.sign(keys.B);
  const resp = await tx.execute(c);
  const rec = await resp.getRecord(c);
  state = saveState({
    associateTx: resp.transactionId.toString(),
    associateStatus: rec.receipt.status.toString(),
    associateFeeHbar: rec.transactionFee.toString(),
  });
  console.log("associate", state.associateStatus, state.associateTx, "fee", state.associateFeeHbar);
}

// AccountBalanceQuery is removed in SDK 2.91 (execute() rejects): read balances from the mirror node.
const { body } = await mirror(`/api/v1/accounts/${state.treasury}`);
console.log("treasury tinybar", body.balance?.balance, "tokens", JSON.stringify(body.balance?.tokens), "key", body.key?._type, "max_auto_assoc", body.max_automatic_token_associations);
c.close();
