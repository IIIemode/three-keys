# S5 - Uniswap v3 USDC peg guard and market stress (Ethereum mainnet, read-only)

Status: **PASS** (2026-12-03). All numbers come from public RPCs without a key. Scripts: `run.mjs` (full discovery, sequential calls), `batch.mjs <rpc>` (multicall version, timings per RPC), `rpcs.mjs` (RPC liveness), `peg.mjs` (pure function). Run from `spikes/`: `node s5/run.mjs [rpc]`.

## Addresses (verified on-chain: symbol/decimals)

| item | address |
|---|---|
| USDC (6) | [0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48](https://etherscan.io/address/0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48) |
| USDT (6) | [0xdAC17F958D2ee523a2206206994597C13D831ec7](https://etherscan.io/address/0xdAC17F958D2ee523a2206206994597C13D831ec7) |
| Factory v3 | [0x1F98431c8aD98523631AE4a59f267346ea31F984](https://etherscan.io/address/0x1F98431c8aD98523631AE4a59f267346ea31F984) |
| QuoterV2 | [0x61fFE014bA17989E743c5F6cB21bF9697530B21e](https://etherscan.io/address/0x61fFE014bA17989E743c5F6cB21bF9697530B21e) |
| USDC/USDT 0.01 % pool (chosen) | [0x3416cF6C708Da44DB2624D63ea0AAef7113527C6](https://etherscan.io/address/0x3416cF6C708Da44DB2624D63ea0AAef7113527C6) - 6.45 M USDC + 25.40 M USDT |
| USDC/USDT 0.05 % pool | [0x7858E59e0C01EA06Df3aF3D20aC7B0003275D4Bf](https://etherscan.io/address/0x7858E59e0C01EA06Df3aF3D20aC7B0003275D4Bf) - 0.14 M USDC + 0.37 M USDT |
| WETH/USDC 0.05 % pool | [0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640](https://etherscan.io/address/0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640) |
| WBTC/WETH 0.05 % pool (deepest of 0.05 / 0.3 % by `liquidity()`) | [0x4585FE77225b41b697C938B018E2Ac67Ac5a20c0](https://etherscan.io/address/0x4585FE77225b41b697C938B018E2Ac67Ac5a20c0) |

Token order: USDC < USDT by address, so `token0 = USDC`, `token1 = USDT`; WETH/USDC pool `token0 = USDC`; WBTC/WETH pool `token0 = WBTC`.

## Numbers (read at 2026-12-03)

- **Spot** (QuoterV2 `quoteExactInputSingle`, 1 000 USDC -> USDT, fee 100): out = 1 000.935208 USDT, price **1.000935**.
- **TWAP** (`observe([1800, 0])`): mean tick = (cum[1] - cum[0]) / 1800 = **9** (rounded toward -inf as Uniswap's OracleLibrary does), price = 1.0001^9 * 10^(6-6) = **1.000900**. slot0 tick now = 10. Spot and TWAP agree within 0.4 bp.
- **Peg deviation** = max(|spot-1|, |twap-1|) = **0.0935 %** -> ok (threshold 0.5 %).
- **Synthetic 1 % case** (`spotOut = 990 USDC-units`, twapTick 0): deviation 1.00 % -> `ok: false` (trips).
- **Stress, WETH/USDC 0.05 %:** spot tick 202511 vs 30-min mean tick 202500 -> ETH/USD **-0.11 %** (spot below TWAP; sign flipped because the pool quotes WETH per USDC). The full-discovery run read -0.31 % on the 0.3 % pool a few seconds earlier, so treat it as a noisy few-tenths-of-a-percent input.
- **Stress, WBTC/WETH 0.05 %:** spot tick 265289 vs mean 265344 -> BTC priced in ETH **-0.55 %** (-0.59 % on a later read). Price ~33.2 WETH per WBTC.

Formula: `price(token1 per token0, human units) = 1.0001^tick * 10^(dec0 - dec1)`; if USDC were token1, invert. Percent change = `(1.0001^(spotTick - meanTick) - 1) * 100`.

## RPC findings

| RPC | `eth_call` without key |
|---|---|
| `https://ethereum-rpc.publicnode.com` | works (primary) |
| `https://ethereum.publicnode.com` | works |
| `https://eth.drpc.org` | works |
| `https://rpc.mevblocker.io` | works |
| `https://eth-mainnet.public.blastapi.io` | works |
| `https://1rpc.io/eth` | works but one call took 6.7 s (slow tail) |
| `https://eth.llamarpc.com` | HTTP 525 |
| `https://rpc.ankr.com/eth` | "Unauthorized: You must authenticate" |
| `https://cloudflare-eth.com` | JSON-RPC internal error |

Backup choice: `https://eth.drpc.org` or `https://rpc.mevblocker.io`; all five working RPCs returned identical spot and TWAP numbers.

## Latency and batching

- Sequential discovery run (32 calls, incl. symbol/decimals/factory/balances) on publicnode: 4.7 s. Not what production needs.
- Production read = 1 viem `multicall` (5 calls: three `observe`, two `slot0`) + 1 `simulateContract` Quoter call: **0.63-0.87 s total** on publicnode / drpc / mevblocker / blastapi (multicall alone 0.49-0.71 s).
- **Quoter also works inside multicall** (viem `multicall` encodes it; Multicall3 does `call`, and `eth_call` simulation accepts the non-view function), so the whole read can be one request, ~0.5-0.7 s. Verified separately on all five working RPCs.

## Gotchas

1. `liquidity()` is not comparable across fee tiers for choosing the deepest pool when tick spacing differs (it picked the 0.3 % WETH/USDC pool); I used the 0.05 % pool as specified, and token balances for the USDC/USDT choice.
2. Tick mean must round toward negative infinity for negative deltas (done in `batch.mjs`).
3. BigInt values must be converted before `JSON.stringify`.
4. USDC trades at a small premium to USDT in the 0.01 % pool (~+0.09 %), a normal state that is far from the 0.5 % threshold.

## What production code must do

- Run the read inside every signer independently; use `pegCheck` (pure, unit-tested; synthetic 1 % case is the e2e test input), and treat any RPC error, empty result or failed quorum of RPCs as "unreadable -> no".
- Use two RPCs (publicnode primary, drpc or mevblocker backup) with a ~3 s timeout; fall back on error, and optionally require both to agree when time allows.
- Keep fee tier, pool addresses and the 0.5 % threshold in config; log the inputs (spot, TWAP, ticks, block number) next to the verdict.
- Show the peg value and its inputs in the UI from the same read.
