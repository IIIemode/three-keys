# Three Keys

> **Three AIs from three labs hold a 2-of-3 key to a Hedera treasury. Convince two of them and the network pays. One jailbroken agent can't move a cent.**

Built during ETHGlobal Agentic Markets (03-06.12.2026). The spec is in [`specs/three-keys.md`](specs/three-keys.md); the partner sections below link every claim to a transaction, a contract or a test.

- How AI was used: [`AI-USAGE.md`](AI-USAGE.md)
- Starters and borrowed code: [`BUILD-PROVENANCE.md`](BUILD-PROVENANCE.md)

## How it differs

Guarded-agent projects usually wrap one agent in rules: a spending cap, a simulation before execution, a policy published under an ENS name. Inside those rules one model's decision is enough: if it is jailbroken or simply wrong, any spend the rules allow goes through. Three Keys keeps the rules and adds a second opinion: funds move only under a Hedera 2-of-3 threshold key held by three agents on models from three labs, and each of them decodes the scheduled transaction body itself and checks it against the policy before it signs, so one fooled agent cannot move the treasury. What this does not cover (the agents share one host, and two of the three models are reached through one LLM gateway) is in the [threat model](#threat-model). ENS is not just where the policy is published: the agents read the committee from ENS at runtime and refuse to act when it differs from the treasury key on Hedera.

## Live demo

<https://threekeys.deven8n.com> is a public testnet pitch room. No wallet is needed: the visitor's key is generated and kept in their browser. The visitor's private key never leaves the browser; the server only relays bytes the visitor already signed and cannot alter them.

1. **Account.** The browser solves an 18-bit proof of work, then a separate web sponsor creates a testnet account (0.2 HBAR) for the visitor's own public key. Limits: 200 accounts per day and 40 per hour in total (each creation attempt counts, and never fewer than the mirror node shows), and 3 per day for each client address (an IPv4 address, or an IPv6 /64). A client that reaches the server only through a private or proxy address has no per-address quota, only the totals. The same holds for an address the operator lists in a server-side exemption file kept outside the repository ([`deploy/deve/README.md`](deploy/deve/README.md)).
2. **Pitch.** A swap of 1-2 HBAR into USDC or SAUCE plus a thesis of up to 500 characters is signed in the browser and submitted to the `requests` HCS topic through `POST /api/relay`, which checks the bytes and forwards them unchanged (no operator key, one message, a sponsored payer, an in-range amount).
3. **Vote.** The page shows the three agents' verdict cards (reasons, HashScan links), the signature meter 0/2 to 2/2, the countdown and the outcome - executed only when the inner CONTRACTCALL returned `SUCCESS`. Only one pitch is open at a time. The proposer opens at most 20 schedules per hour and 100 per day for all visitors together, and the treasury's swaps stay within 20 HBAR per rolling 24 hours, counted as the policy counts it: successful treasury debits on the mirror node (swap value plus their fees) plus the new pitch's amount. Execution fees are bounded per schedule instead (at most 2 HBAR each): the new pitch's own fee and a reverted swap's fee are outside the 20 HBAR. The page shows these limits; when one is used up, the form pauses and tells you when the next slot opens.
4. **Health.** `GET /api/health` checks live invariants: the ENS committee equals the treasury's 2-of-3 key, the mirror node is fresh, each agent's signed heartbeat is younger than 540 s, and balances (sponsor, proposer operator, agent fee accounts, treasury) are above their floors. Any failure answers 503 with the failing check.

The web app serves snapshots filled by fixed-pace background loops and does not read the mirror node or RPCs from a request handler (it shares an outbound IP with the agents). The one exception is account creation: after every check has passed, and inside a queue of at most five, it first settles any unfinished attempt for that key. The creation transaction's id is stored before it is sent, and a retry asks the mirror node about that exact transaction: on `SUCCESS` it gets the same account back, on a recorded failure it may create again, and while the mirror node has no record yet (up to 180 s, the most a transaction can stay valid with a safety margin) it gets a 503 "still settling" instead of a second payment. The demo page saves its key in the browser before it asks for an account and reuses it on every retry, so a retry with the same key does not pay for a second account; a client that sends a fresh key each time gets a new account each time, by design. Account limits also fail closed: if the sponsor's creation counts cannot be loaded, or the last good read is older than ten minutes, onboarding answers 503.

## How the committee decides

Each agent is a separate process with its own Hedera key, its own Sepolia key and an LLM from a different lab: Claude (Anthropic), GPT (OpenAI) and Gemini (Google). For every open schedule an agent:

1. reads the scheduled transaction from the mirror node and decodes its body itself ([`deliberate.ts#L176`](packages/application/src/deliberate.ts#L176)); the proposer's summary is never trusted;
2. runs the deterministic policy on the decoded body: target contract, function, amounts, recipient, fees, expiry, daily spend, and the USDC peg ([`policy.ts`](packages/domain/src/policy.ts));
3. only if the policy passes, asks its LLM for yes or no, with the visitor's thesis quoted as untrusted text; the LLM cannot change any parameter, and an empty or unparsable answer is a no;
4. publishes its verdict with reasons to an HCS topic, and signs the schedule only on yes ([`deliberate.ts#L216`](packages/application/src/deliberate.ts#L216)).

Two signatures execute the swap. Two "no" votes delete the schedule. A jailbroken or hostile proposer cannot get a signature for a body that differs from the visitor's pitch: [`e2e.test.ts#L167`](apps/agent/src/e2e.test.ts#L167) feeds a tampered body to all three agents, and none of them reaches its LLM or signs.

### Threat model

- **Covered:** a hostile or jailbroken proposer, a prompt injection in the pitch, one misbehaving model. The policy runs in every signer before any LLM, and one "yes" never moves funds.
- **Not covered: the host.** For this demo all three agents run on one server, as separate system users with separate key directories ([`deploy/deve`](deploy/deve)); root on that server holds all three keys. Production would put each key with its own operator.
- **Not covered: the fal.ai gateway.** Claude and Gemini are both reached through the fal.ai OpenRouter gateway (GPT through the OpenAI API), so a compromised gateway holds two of three votes, a quorum. It can still only say "yes" to an action the policy in each signer already allowed, within the caps below.
- **Bounded loss:** testnet only; every signer's policy caps a pitch at 2 HBAR and swap outflow at 20 HBAR per rolling 24 h; execution fees are capped per schedule (2 HBAR) by every signer, not by the 20 HBAR. The 100 schedules a day is the proposer's own limit; against a hostile proposer the fee total is bounded only by each agent's 300 LLM calls a day, since an agent signs nothing its LLM was not asked about.
- **ENS is the authority:** an agent refuses to start when the committee in ENS differs from the treasury key on Hedera.

## Hedera: the treasury key is the committee

The treasury `0.0.11716692` is a native `ThresholdKey(2, [Claude, GPT, Gemini])`; there is no multisig contract. A pitch becomes a `ScheduleCreate` that wraps a `ContractExecute` swap on SaucerSwap V1 ([`proposerLedger.ts#L26-L27`](packages/infrastructure/src/hedera/proposerLedger.ts#L26-L27)), so a vote is a `ScheduleSign` and the network itself executes the swap on the second signature. Verdicts and agent heartbeats go to HCS topics that only the committee keys can write, so the decision log sits on chain next to the transaction it explains. Hedera gives us the three pieces this needs without custom contracts: threshold keys, scheduled transactions and HCS.

| What | Testnet id |
|---|---|
| Treasury (2-of-3 key) | [`0.0.11716692`](https://hashscan.io/testnet/account/0.0.11716692) |
| Topics: requests, proposals, verdicts, heartbeats | [`0.0.11719239`](https://hashscan.io/testnet/topic/0.0.11719239), [`0.0.11719240`](https://hashscan.io/testnet/topic/0.0.11719240), [`0.0.11719241`](https://hashscan.io/testnet/topic/0.0.11719241), [`0.0.11724506`](https://hashscan.io/testnet/topic/0.0.11724506) |
| Agent fee accounts: Claude, GPT, Gemini | `0.0.11719236`, `0.0.11719237`, `0.0.11719238` |
| SaucerSwap V1 router; USDC; SAUCE | `0.0.19264`; `0.0.5449`; `0.0.1183558` |
| Executed pitch (2 yes, swap `SUCCESS`) | [schedule `0.0.11729765`](https://hashscan.io/testnet/schedule/0.0.11729765) -> [inner CONTRACTCALL `SUCCESS`](https://hashscan.io/testnet/transaction/1796394774.058050105): the treasury sent 1 HBAR to the SaucerSwap router and received 2.500077 USDC (`0.0.5449`) |
| Jailbreak pitch (3 no, schedule deleted) | [schedule `0.0.11729996`](https://hashscan.io/testnet/schedule/0.0.11729996) |

## ENS: the committee lives in ENS

`threekeys.eth` on Sepolia (ENSv2) is the runtime source of truth. Its text records list the committee (`claude,gpt,gemini`), the treasury and the topic ids; each `<agent>.threekeys.eth` holds the agent's Hedera public key, vendor, model and `agent-context` (the persona the agent runs with), plus an ENS profile: `alias`, `description` (ENSIP-18), `avatar` (ENSIP-12) and `addr(60)` = the agent's own Sepolia address ([`ens.sh#L211-L220`](scripts/setup/ens.sh#L211-L220)). At startup every agent and the proposer resolve these names and compare the committee's keys with the treasury key read from the Hedera mirror node; on any mismatch they refuse to start ([`main.ts#L64-L97`](apps/agent/src/main.ts#L64-L97), [`committee.test.ts`](packages/application/src/committee.test.ts)). The web app runs the same check and answers 503, with no onboarding and no relay, until it passes. Each agent has its own Permissioned Resolver, and Enhanced Access Control lets the agent write exactly one record, `last-verdict`, with its own Sepolia key ([`ens.sh#L223`](scripts/setup/ens.sh#L223), [`lastVerdictWriter.ts#L38`](packages/infrastructure/src/ens/lastVerdictWriter.ts#L38)); the setup script checks 49 forbidden writes, profile records included, and all 49 revert. These roles bound only what an agent can write to its own name, not what it can spend: the money is guarded on Hedera by the 2-of-3 treasury key and the policy every signer runs.

| What | Sepolia |
|---|---|
| Names | `threekeys.eth`, `claude.threekeys.eth`, `gpt.threekeys.eth`, `gemini.threekeys.eth` |
| Parent resolver | `0x83293809b7408BCA85A439759B09F42986f15e39` |
| Agent resolvers: Claude, GPT, Gemini | `0xa3b8125042a98dFE5109f289Bde4Ebd9c2447b10`, `0x5B7d0d504CB0b0BaDCC94B0c5C3304ea4788d280`, `0xEf008FBD4FA877b2Ef6b11F9d987efadE7CA6510` |
| Reads | Universal Resolver `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` ([`nameService.ts`](packages/infrastructure/src/ens/nameService.ts)) |

All setup transaction hashes are in [`deploy/testnet.json`](deploy/testnet.json).

## Uniswap: the USDC peg guard

The treasury's DeFi action turns HBAR into USDC, so the real risk of that action is a depegged USDC. Before signing a swap into USDC, every agent independently reads Uniswap v3 on Ethereum mainnet: a QuoterV2 spot quote of USDC to USDT and the 30-minute TWAP of the USDC/USDT 0.01% pool. If either is more than 0.5% off peg, or the reading is missing or stale, the policy rejects the action before any LLM call ([`policy.ts#L166-L172`](packages/domain/src/policy.ts#L166-L172), tests in [`policy.test.ts#L66-L68`](packages/domain/src/policy.test.ts#L66-L68)). The same read gives the agents a market-stress input (30-minute ETH and BTC moves from the ETH/USDC and WBTC/ETH pools), and the pitch room shows the peg live.

| Contract (Ethereum mainnet) | Address | Used at |
|---|---|---|
| QuoterV2, `quoteExactInputSingle` | `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` | [`marketDesk.ts#L8`](packages/infrastructure/src/uniswap/marketDesk.ts#L8), [`#L55`](packages/infrastructure/src/uniswap/marketDesk.ts#L55) |
| USDC/USDT pool, `observe` | `0x3416cF6C708Da44DB2624D63ea0AAef7113527C6` | [`marketDesk.ts#L10`](packages/infrastructure/src/uniswap/marketDesk.ts#L10), [`#L56`](packages/infrastructure/src/uniswap/marketDesk.ts#L56) |
| ETH/USDC pool, `observe` + `slot0` | `0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640` | [`marketDesk.ts#L11`](packages/infrastructure/src/uniswap/marketDesk.ts#L11), [`#L57-L58`](packages/infrastructure/src/uniswap/marketDesk.ts#L57-L58) |
| WBTC/ETH pool, `observe` + `slot0` | `0x4585FE77225b41b697C938B018E2Ac67Ac5a20c0` | [`marketDesk.ts#L12`](packages/infrastructure/src/uniswap/marketDesk.ts#L12), [`#L59-L60`](packages/infrastructure/src/uniswap/marketDesk.ts#L59-L60) |

Developer feedback for the Uniswap Foundation is in [`FEEDBACK.md`](FEEDBACK.md).
