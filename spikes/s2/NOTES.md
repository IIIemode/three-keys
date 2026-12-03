# Spike S2 - scheduled SaucerSwap V1 swap + body decoder

**Status: PASS** (spec section 9: inner CONTRACTCALL SUCCESS, USDC delta in the treasury, decoder reproduces every field). First attempt, 1 of the 3 allowed swaps used (2 HBAR). The off-chain multisig fallback was not needed.

Testnet, run on 03.12.2026. Scripts: `run.mjs` (quote -> schedule -> decode -> sign A, B -> outcome), `decode.mjs` (reference decoder, pure). Raw output: `run-log.json` (includes the base64 body, usable as a golden test fixture). Helpers and the treasury come from `../s1/`.

Run from `spikes/`: `node --env-file=<operator env file> s2/run.mjs 2` (amount in HBAR, capped at 5).

## IDs

| what | id | link |
|---|---|---|
| treasury | `0.0.11716692` | [account](https://hashscan.io/testnet/account/0.0.11716692) |
| schedule (memo `s2-swap-mx7unbq7`) | `0.0.11716779` | [schedule](https://hashscan.io/testnet/schedule/0.0.11716779) |
| ScheduleCreate (operator pays, admin = operator key) | `0.0.11597533@1796320165.480017248` | [tx](https://hashscan.io/testnet/transaction/1796320169.414571879) |
| ScheduleSign A / B | consensus `1796320173.802975826` / `1796320178.114330946` | [A](https://hashscan.io/testnet/transaction/1796320173.802975826), [B](https://hashscan.io/testnet/transaction/1796320178.114330946) |
| inner CONTRACTCALL, SUCCESS | consensus `1796320178.114330947`, EVM hash `0xf236b6d0…157b5b` | [tx](https://hashscan.io/testnet/transaction/1796320178.114330947) |
| child USDC transfer pool -> treasury | consensus `1796320178.114330950` | [tx](https://hashscan.io/testnet/transaction/1796320178.114330950) |

## Numbers

| item | value |
|---|---|
| payable amount | 200,000,000 tinybar (2 HBAR) |
| quote `getAmountsOut` | 5,036,768 USDC units (5.036768 USDC, 6 decimals) |
| `amountOutMin` (2 % slippage) | 4,936,032 |
| deadline | 1796320767 (unix **seconds**, now + 600) |
| gas: mirror estimate / limit / used | 158,524 / 400,000 / 143,721 |
| treasury USDC delta | **+5,036,768** (exactly the quote) |
| treasury HBAR delta | -2.652 HBAR = 2 payable + 0.652 fee for the inner call (charged to the treasury) |
| ScheduleCreate fee (operator) | 1.9157 HBAR (10x a transfer-body schedule) |
| ScheduleSign fee | 0.0211 HBAR each |
| last signature -> `executed_timestamp` on mirror | 4.8 s |

## Addresses (exact)

| entity | id | EVM address used |
|---|---|---|
| SaucerSwap V1 RouterV3 | `0.0.19264` | `0x0000000000000000000000000000000000004b40` |
| WHBAR **token** (path[0]) | `0.0.15058` | `0x0000000000000000000000000000000000003ad2` |
| WHBAR contract (receives the HBAR, NOT in the path) | `0.0.15057` | `0x0000000000000000000000000000000000003ad1` |
| USDC (path[1]) | `0.0.5449` | `0x0000000000000000000000000000000000001549` |
| recipient `to` = treasury long-zero | `0.0.11716692` | `0x0000000000000000000000000000000000b2c854` |
| V1 HBAR/USDC pair | `0.0.2661044` | `0x87664e55d9606657f049139ff654390a72657667` |

`router.WHBAR()` returns the WHBAR **contract** `0x…3ad1`; putting it in the path reverts with `UniswapV2Router: INVALID_PATH` (seen in the mirror simulation). The path must use the WHBAR **token** `0x…3ad2`.

## How each piece was done

- **Quote:** router `getAmountsOut(amountIn, [WHBAR token, USDC])` through mirror `POST /api/v1/contracts/call` `{data, to: router, block: "latest"}` - free, no key. `amountIn` in tinybar (WHBAR has 8 decimals).
- **Dry run + gas:** same endpoint with `from` = treasury long-zero, `value` = amount in **tinybar**, `estimate: true` -> gas estimate; without `estimate` it returns the swap's `amounts[]`, so the full swap can be simulated before anything is scheduled. Limit used: max(1.5 x estimate, 400k).
- **Schedule:** `ScheduleCreateTransaction` with inner `ContractExecuteTransaction` (`setContractId(0.0.19264)`, `setGas`, `setPayableAmount(tinybar)`, `setFunctionParameters(calldata)`), `setPayerAccountId(treasury)`, `setAdminKey(operator)`, `setScheduleMemo`, `setExpirationTime(now + 10 min)`. Calldata from viem `encodeFunctionData` (`swapExactETHForTokens`, selector `0x7ff36ab5`).
- **Inner result:** `executed_timestamp` on the schedule only says the quorum was reached. The call outcome is in `/api/v1/transactions/<creator>-<sec>-<nanos>?scheduled=true` (`name=CONTRACTCALL`, `result`) and in the contract result `/api/v1/contracts/results/<evm hash>` or `/api/v1/contracts/0.0.19264/results/<consensus timestamp>` (`result`, `status`, `error_message`, `gas_used`, `logs`). `/api/v1/contracts/results/<timestamp>` returns 400. The ScheduleSign that triggers execution reports SUCCESS regardless of the inner outcome.
- **USDC delta:** the CONTRACTCALL row has empty `token_transfers`; the HTS movement is a child CRYPTOTRANSFER at the parent timestamp + 3 ns (`token_transfers`: pool `0.0.2661044` -5,036,768, treasury +5,036,768) and an ERC-20 `Transfer` log from `0x…1549` in the contract result. Balance via `/api/v1/accounts/{treasury}` -> `balance.tokens`.

## Decoder (`decode.mjs`)

- Source: mirror `/api/v1/schedules/{id}` -> `transaction_body` = base64 of the protobuf `SchedulableTransactionBody`.
- Protobuf: `proto.SchedulableTransactionBody.decode` from `@hiero-ledger/proto` (a dependency of the SDK, resolved via `createRequire` from the SDK path). The oneof name (`body.data`) gives the kind (`contractCall`, `cryptoTransfer`, ...). `contractCall` holds `contractID`, `gas`, `amount` (payable, tinybar), `functionParameters`. The body also carries `transactionFee` (max fee, SDK default 2 HBAR here), the inner `memo` (empty; the pitch id lives in the schedule memo) and `maxCustomFees` (0).
- ABI: viem `decodeFunctionData` with the `swapExactETHForTokens` fragment; long-zero addresses mapped back to `0.0.N`.
- Schedule-level fields (payer, schedule memo, admin key, expiration) are **not** in the body; `decodeMirrorSchedule(json)` takes them from the same mirror response.
- Check (`run.mjs`, done before any agent signed, as a signer would): payer, schedule memo, kind, contract id, selector, function name, path, recipient address, recipient entity id, payable amount, `amountOutMin`, deadline, gas, admin key, expiration second - **15/15 fields equal to what was submitted**. The contract result's `function_parameters` also equals the submitted calldata byte for byte.

## Gotchas
- Contract result `from` = `0x…b0f6dd` = the **creator** (operator) account, because the scheduled transaction id carries the creator; yet the HBAR and the fee came from the treasury. Do not use `from` or the transaction id to check who paid; use the schedule `payer_account_id` and `transfers`.
- The scheduled CONTRACTCALL was charged 0.652 HBAR at a 400k gas limit with 143.7k used: oversized gas limits cost real HBAR (Hedera refunds only part of unused gas).
- ScheduleCreate with a contract-call body costs ~1.9 HBAR, not the ~0.2 HBAR of a transfer schedule.
- Mirror estimate varied between calls (140k with `amountOutMin = 1`, 158.5k with the real value) and was above actual use (143.7k).

## What production code must do
1. Signers decode `transaction_body` themselves and check every field in the table above plus the schedule-level payer and memo; reject any `kind` other than `contractCall`, any selector other than `0x7ff36ab5`, `maxCustomFees > 0`, and a body `transactionFee` above a cap.
2. Path = `[0x…3ad2, 0x…1549]` (USDC) or `[0x…3ad2, SAUCE]`; never the WHBAR contract address.
3. Recipient = the treasury long-zero address; compare both the address and its `0.0.N`.
4. Units: payable and `value` in tinybar; `amountOutMin` in token base units (USDC 6 decimals); deadline in unix seconds.
5. Quote with `getAmountsOut` on the mirror; simulate the full swap (`from` = treasury, `value`) before ScheduleCreate so a reverting swap never reaches the agents.
6. Gas limit about 1.25-1.5 x the mirror estimate with a hard cap the signers enforce (e.g. 300k), since gas limit drives the treasury's fee.
7. Show "executed" only from the inner CONTRACTCALL `result == SUCCESS` (and the child USDC transfer), never from ScheduleSign or `executed_timestamp` alone.
8. Domain stays pure: the protobuf/ABI byte decoding can live in an infrastructure adapter that returns this plain object, with the domain verifying it; keep the base64 body from `run-log.json` as a golden fixture so a decoder change that drops a field turns a test red.
9. Proposer budget: ~1.95 HBAR per swap proposal (create + delete if rejected); treasury budget: amount + ~0.4-0.7 HBAR fee per executed swap.
