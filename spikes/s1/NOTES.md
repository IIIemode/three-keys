# Spike S1 - threshold-key treasury + scheduled transfer + admin delete

**Status: PASS** (spec section 9: "executed on 2nd signature; delete works"). Retry check: **PASS** (no double execution).

Testnet, run on 03.12.2026. Scripts: `setup.mjs` (keys, treasury, associations), `run.mjs` (schedules), `retry.mjs` (retry semantics), `lib.mjs` (shared helpers). Raw output: `run-log.json`, `retry-log.json`; public IDs: `state.json` (no keys).

Run from `spikes/`: `SPIKE_ARM_SIGNING=1 node --env-file=<operator env file> s1/setup.mjs` (without the flag `lib.mjs` refuses to load agent keys) (then `run.mjs`, `retry.mjs`). Agent keys live in key files outside the repo (private key hex, mode 600); only public keys are printed.

## IDs

| what | id | link |
|---|---|---|
| treasury, key `ThresholdKey(2,[A,B,C])`, max auto associations -1 | `0.0.11716692` | [account](https://hashscan.io/testnet/account/0.0.11716692) |
| treasury create (100 HBAR) | `0.0.11597533@1796319778.183745542` | [tx](https://hashscan.io/testnet/transaction/1796319785.877091084) |
| TokenAssociate USDC 0.0.5449 + SAUCE 0.0.1183558, signed A+B | `0.0.11597533@1796319780.925201971` | [tx](https://hashscan.io/testnet/transaction/1796319787.917242104) |
| schedule #1: 1 HBAR treasury -> operator, executed | `0.0.11716734` | [schedule](https://hashscan.io/testnet/schedule/0.0.11716734) |
| schedule #1 sign A / sign B (triggers execution) | consensus `1796319980.054421104` / `1796319984.133348067` | [A](https://hashscan.io/testnet/transaction/1796319980.054421104), [B](https://hashscan.io/testnet/transaction/1796319984.133348067) |
| schedule #1 inner CRYPTOTRANSFER SUCCESS | consensus `1796319984.133348068` | [tx](https://hashscan.io/testnet/transaction/1796319984.133348068) |
| schedule #2: signed by A, deleted by admin key | `0.0.11716738` | [schedule](https://hashscan.io/testnet/schedule/0.0.11716738) |

Agent public keys (compressed secp256k1): A `024ccb19…a36a4f`, B `0246bbc4…afaa57c`, C `02eb6a24…fece8637` (full values in `state.json`).

Earlier development runs (same flow, crashed on a mirror-id formatting bug after execution) left executed schedules `0.0.11716707` and `0.0.11716726`; each moved 1 HBAR treasury -> operator.

## Findings

### Execution and mirror view
- Schedule executes in the same consensus round as the 2nd agent signature: sign B at `…984.133348067`, inner transfer at `…984.133348068` (+1 ns).
- Mirror `/api/v1/schedules/{id}` fields that matter: `executed_timestamp` (null until executed), `deleted`, `signatures[]` (`public_key_prefix` = base64 of the full 33-byte compressed key, `consensus_timestamp`), `payer_account_id`, `creator_account_id`, `memo`, `admin_key`, `expiration_time` (null = network default), `wait_for_expiry`, `transaction_body`.
- After A: `executed_timestamp = null`, signatures = operator + A. After B: `executed_timestamp` set, signatures = operator, A, operator, B, operator.
- **The signature list is not the committee vote list.** The operator's key appears on ScheduleCreate and again on every ScheduleSign (it pays for them and its signature is recorded on the schedule). Count votes only by `public_key_prefix` in {A, B, C}, deduplicated.
- Latency: ScheduleCreate submit -> visible on mirror 4.3 s; ScheduleSign B submit -> `executed_timestamp` visible on mirror 4.4 s; create submit -> executed visible on mirror 12.4 s including both signatures.
- Inner scheduled tx on the mirror: `/api/v1/transactions/<creator>-<sec>-<nanos>?scheduled=true`, `name=CRYPTOTRANSFER`, `result=SUCCESS`, `scheduled=true`. Its `transaction_id` carries the **creator** (operator) account, not the schedule payer; the HBAR left the treasury (`transfers`). The scheduled HBAR transfer was charged `charged_tx_fee = 0` to the treasury.

### Edge cases (status codes as seen in receipts, not prechecks)
| action | result |
|---|---|
| ScheduleSign by C after execution | `SCHEDULE_ALREADY_EXECUTED` |
| ScheduleCreate with an identical body while the schedule is open | `IDENTICAL_SCHEDULE_ALREADY_CREATED`, receipt `scheduleId` = the existing schedule |
| ScheduleCreate identical to an **already executed** schedule | also `IDENTICAL_SCHEDULE_ALREADY_CREATED` -> existing id (dedup survives execution, at least until expiry) |
| ScheduleDelete by the admin (operator) key | `SUCCESS`; mirror shows `deleted: true`, `executed_timestamp: null`, earlier signatures kept |
| ScheduleSign by B after delete | `SCHEDULE_ALREADY_DELETED` |
| ScheduleSign by A twice (new transaction id each time) | 1st `SUCCESS`, 2nd `NO_NEW_VALID_SIGNATURES` (fee still charged) |

### Retry semantics (`retry.mjs`)
- Re-submitting the identical signed bytes (same transactionId, same node) after the receipt: precheck `DUPLICATE_TRANSACTION`.
- Same transactionId frozen for another node (0.0.4) after the receipt: precheck `DUPLICATE_TRANSACTION`.
- "Timeout" case: the same transactionId fired at node 0.0.3 and 0.0.4 concurrently before any receipt: node 3 accepted, node 4 precheck `DUPLICATE_TRANSACTION`; receipt `SUCCESS`, no duplicate receipts; the mirror lists exactly one transaction.
- Treasury delta was exactly 2 x 0.1 HBAR for the two scenarios: **no double execution**.

### Fees observed (operator pays unless noted)
AccountCreate 1.341 HBAR; TokenAssociate (2 tokens) 1.920; ScheduleCreate (transfer body) 0.192; ScheduleSign 0.021; ScheduleDelete 0.019; CryptoTransfer 0.0019; scheduled CryptoTransfer charged to the treasury 0.

## Gotchas
- SDK 2.91: `AccountBalanceQuery.execute()` rejects ("no longer supported"); read balances from the mirror `/api/v1/accounts/{id}`.
- `ScheduleCreateTransaction.setPayerAccountId` needs an `AccountId` object; a string fails inside the SDK with `_toProtobuf is not a function`.
- `receipt.scheduledTransactionId.toString()` ends with `?scheduled`; the mirror path needs `0.0.x-sec-nanos` plus the query `?scheduled=true`.
- Setting no explicit `expirationTime` shows `expiration_time: null` on the mirror (network default 30 min applies).

## What production code must do
1. Count votes from `signatures[]` only for committee keys (match by full compressed-key base64), dedupe; ignore the proposer's key.
2. Treat `executed_timestamp != null` as "executed by quorum", then read the inner result separately (S2: a schedule can execute with a failing inner call).
3. Make every schedule body unique per pitch (`pitchId` in the schedule memo); a repeat body - even after execution - returns the old schedule id.
4. The proposer can retry ScheduleCreate safely: `IDENTICAL_SCHEDULE_ALREADY_CREATED` returns the existing `scheduleId`, so treat it as success-with-existing-id.
5. A signer retrying after a timeout should re-send the same signed bytes (same transactionId): the network answers `DUPLICATE_TRANSACTION` instead of executing twice. Map `DUPLICATE_TRANSACTION`, `NO_NEW_VALID_SIGNATURES`, `SCHEDULE_ALREADY_EXECUTED` to "my vote is already in / done", and `SCHEDULE_ALREADY_DELETED` to "rejected".
6. Rejection = ScheduleDelete by the proposer's admin key; the UI reads `deleted: true` from the mirror.
7. Expect ~4-5 s from the last signature to mirror visibility; poll, don't sleep once.
8. A ScheduleSign needs a fee payer. In this spike the operator paid and the agent key only added its signature. In production each agent worker needs its own small fee-paying account (simplest: an account whose key is the agent's own key, so the payer signature and the vote are the same key); no proposer code may hold A, B or C.
9. Budget the proposer at ~0.2 HBAR per transfer schedule (S2: ~1.9 HBAR per swap schedule) plus 0.021 HBAR per agent signature.
