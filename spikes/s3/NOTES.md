# S3 - visitor onboarding via hollow account (Hedera testnet)

Status: **PASS** (2026-12-03). Fresh secp256k1 key -> alias transfer -> hollow account -> visitor-paid HCS message signed only by the visitor key -> account completed, payer = visitor. Script: `run.mjs` (run from `spikes/` with the operator env loaded by `node --env-file`). The fallback (`AccountCreateTransaction`) was not needed and not run.

## Steps and results (run of 2026-12-03)

| step | result |
|---|---|
| key | `PrivateKey.generateECDSA()`; alias = `publicKey.toEvmAddress()` = `0xe0773ba11e1b61be503cfa9f630dcb532ac32760` |
| alias transfer | `TransferTransaction` operator -0.5 HBAR -> `AccountId.fromEvmAddress(0, 0, evm)`; tx `0.0.11597533@1796319969.188802117`, SUCCESS, 3.0 s incl. consensus wait |
| mirror lookup | `GET /api/v1/accounts/0x<evm>` returned 404 for ~1.5 s, then 200 on try 4 (500 ms poll): **lag ~2.0 s**. New account `0.0.11716733` |
| hollow state | mirror `key: null`, `ethereum_nonce: 0`, balance 50 000 000 tinybar |
| topic | `TopicCreateTransaction` without submit key, operator pays: `0.0.11716736` |
| visitor message | `TopicMessageSubmitTransaction`, payer = visitor, signed only by visitor key; tx `0.0.11716733@1796319976.126617037`, SUCCESS, 2.8 s, sequence 1 |
| completed | mirror `key: {_type: ECDSA_SECP256K1, key: 0286ac...}` appeared ~3 s after submit; balance 49 674 331 tinybar |
| mirror message | `GET /topics/0.0.11716736/messages/1` -> `payer_account_id = 0.0.11716733` |

HashScan: [account](https://hashscan.io/testnet/account/0.0.11716733), [topic](https://hashscan.io/testnet/topic/0.0.11716736), [alias transfer](https://hashscan.io/testnet/transaction/0.0.11597533-1796319969-188802117), [visitor message](https://hashscan.io/testnet/transaction/0.0.11716733-1796319976-126617037).

## Exact fees (from mirror `charged_tx_fee`, 1 HBAR = 10^8 tinybar)

- Alias transfer, sender side: CRYPTOTRANSFER **191 570 tinybar (0.0019 HBAR)** + child CRYPTOCREATEACCOUNT (auto-creation, nonce 1) **95 785 439 tinybar (0.958 HBAR)**. Total sender cost = 0.5 transferred + 0.960 fees = **~1.46 HBAR per onboarded visitor**.
- Visitor side, message (short text): **325 669 tinybar (0.0033 HBAR)** paid from the visitor's 0.5 HBAR, so 0.5 HBAR covers ~150 such messages.
- Completion itself is free: child CRYPTOUPDATEACCOUNT (nonce 1, same transaction id as the message), fee 0, sets the key.
- Whole spike (incl. one earlier aborted run that crashed on `getRecord`) cost ~3 HBAR from the operator, within the 10 HBAR budget.

## Gotchas

1. **Hollow vs completed = mirror `key`.** `null` while hollow, `ECDSA_SECP256K1` object after the first visitor-signed transaction. There is no explicit "hollow" flag.
2. **Alias lookup needs a retry loop.** First 200 came after ~2 s; poll every 500 ms with a 30-60 s cap. The transfer's receipt has no `accountId` (`autoAccountId: null` in the SDK receipt), so the mirror lookup by EVM address is the only way to learn the id (the child create-account record exists, but the receipt of the parent does not carry it).
3. **Visitor-signed transaction without an operator client:** `new TopicMessageSubmitTransaction().setTopicId(t).setMessage(m).setTransactionId(TransactionId.generate(visitorAccountId)).freezeWith(client)` then `await tx.sign(visitorKey)` then `tx.execute(client)`. The client needs no operator; `freezeWith` picks the node. `getReceipt(client)` is free and needs no operator; `getRecord(client)` is a paid query and throws "client must have an operator" - production should read fees and results from the mirror node instead.
4. The mirror shows two transactions with the same id for the completing message (nonce 0 SUBMIT, nonce 1 child UPDATE); when searching by id filter `nonce === 0`.
5. The Node process does not exit after SDK use unless `client.close()` is called (gRPC channels stay open).
6. Operator HBAR balance delta is not a clean measure of cost here: another agent used the same account in parallel. The numbers above come from mirror records.

## Browser support of `@hiero-ledger/sdk` (checked, not built)

Version 2.91.0. `package.json` `exports["."]` has a `browser` condition (`lib/browser.js` / `.cjs`) plus a `react-native` entry, and the README has a "Browser Usage" section with a UMD build (`dist/umd.min.js`, global `sdk`) and browser integration tests. So browser use is officially supported. Not verified here: that gRPC-web reaches testnet nodes directly from a page without a proxy.

## What production code must do

- Generate the key in the browser (viem `generatePrivateKey` or SDK), keep it in localStorage, derive the alias from the public key; the backend sponsor sends 0.5 HBAR to the alias with a daily cap (~1.46 HBAR real cost per visitor, not 0.5).
- Poll the mirror for the account id (500 ms, cap 60 s) and show a "creating your account" state; ~2 s typical.
- The visitor's first message must be signed by the visitor key with `TransactionId.generate(visitorAccountId)`; treat `key != null` on the mirror as "onboarded". Do not read `getRecord` with the visitor client.
- Read charged fees and payer from the mirror (`charged_tx_fee`, `payer_account_id`), not from SDK records.
- Never log or print the visitor key; test keys live under the local config directory with mode 600.
