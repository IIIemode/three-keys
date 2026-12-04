# Uniswap developer feedback

Feedback from building the USDC peg guard of Three Keys during ETHGlobal Agentic Markets (03-06.12.2026). What we used: QuoterV2 `quoteExactInputSingle` and pool `observe`/`slot0` on Ethereum mainnet, read with viem through public RPCs, see [`marketDesk.ts`](packages/infrastructure/src/uniswap/marketDesk.ts). Where it is used is in the README, section "Uniswap: the USDC peg guard".

## What worked

- **Keyless on-chain reads.** A peg check needs only a quote and a TWAP. QuoterV2 and the pool oracle answer a plain `eth_call` on any public RPC, so three independent agents can each read the same pools with no shared key and no shared server. All six reads fit in one multicall.
- **The v2 router interface travels.** Our swap runs on Hedera, where Uniswap is not deployed. SaucerSwap V1 exposes the Uniswap V2 router interface, so `swapExactETHForTokens` and `getAmountsOut` worked with the standard ABI and our decoder checks the standard selector.
- **Two views of one price.** The guard compares both the QuoterV2 spot quote and the 30-minute TWAP with 1.0 and rejects if either is more than 0.5 % off, so pushing the spot price back to 1.0 for one block cannot make a depegged USDC pass.

## What slowed us down

- **The Trading API needs a key even for a quote.** A keyless `POST /v1/quote` returns 401. For a hackathon agent that only reads a price, a small keyless, rate-limited quote tier would remove a signup step; we fell back to QuoterV2.
- **QuoterV2 is `nonpayable`, not `view`.** Typed clients treat it as a write, so a quote has to go through `eth_call` (we call it inside a multicall). This is documented for the contract, but a read example for viem next to it would help.
- **No ready TWAP helper for viem.** We turned `observe` tick cumulatives into a mean tick by hand, including the round-toward-negative-infinity rule from `OracleLibrary.consult`. A small documented helper, or a worked example next to the oracle docs, would remove that rounding detail from every integrator.
- **Token order is easy to get wrong.** Whether USDC is `token0` flips the TWAP price; our tests cover both orders. A note in the pool docs on reading the price of `token1` in terms of `token0` would help.
