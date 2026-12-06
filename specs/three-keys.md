---
description: "Three Keys - spec v2 for ETHGlobal Agentic Markets (03-06.12.2026): three AI agents of different vendors hold a native Hedera 2-of-3 key over a treasury, visitors pitch DeFi actions, scheduled transactions collect signatures; ENSv2 committee discovery, Uniswap USDC peg guard; facts verified 02.12, reviewed by Codex"
---
# Three Keys - spec v2 (02.12.2026)

Written 02.12.2026, before hacking started (planning only, no code). This is the working spec the agents implement; changes after the start are logged in git history. Facts tagged [verified] were checked 02.12 against docs, mirror node or live calls; sources in [Verified facts](#verified-facts).

## 0. Changes in v2 (after cross-vendor review by Codex, 02.12)

Codex found 14 issues (4 critical). All accepted: signers verify the decoded scheduled transaction, not a pitch summary; deterministic policy runs at every signer; one open schedule at a time (no cap races); authenticated HCS topics; onboarding capped against faucet drain; hollow-account spike; ENS becomes authoritative at runtime (workers resolve the committee and check it against the treasury key); Uniswap becomes a USDC peg guard used by every signer; scope cut to one route family; rejection shown in seconds via two "no" verdicts. Honest claim: vendor diversity protects against one model failing or being jailbroken, not against a host compromise.

## 1. One line (focal point - title, first 10 s of video, README top, UI header)

> **Three AIs from three labs hold a 2-of-3 key to a Hedera treasury. Convince two of them and the network pays. One jailbroken agent can't move a cent.**

## 2. Prize map: criterion -> what we build -> demo step -> evidence

Submit to 3 partners: **Hedera "Smartest DeFi Agent"**, **ENS "Best Integration of AI Agents with ENSv2"**, **Uniswap "Build with Uniswap" (From Scratch)**.

| Partner criterion | What we build | Demo step | Evidence for the judge |
|---|---|---|---|
| Hedera: AI agent decides and executes a DeFi action on Hedera | committee approves -> scheduled `ContractExecute` swap HBAR -> USDC/SAUCE on SaucerSwap V1 executes by itself | pitch -> 2 signatures -> swap | HashScan: executed inner CONTRACTCALL status, token transfer record, treasury balance delta (not just the schedule) |
| Hedera bonus: limits, human-in-the-loop, decision log in HCS, multiple agents | deterministic policy at every signer; 3 independent agent processes; verdicts in an authenticated HCS topic before signing | live deliberation stream | topic on HashScan; policy tests |
| Hedera rubric Integration (15%) | threshold key whose signers are AIs; Schedule Service (vote = signature, two "no" = deletion); HCS; HTS; SaucerSwap | key + schedule + topic + swap in one flow | README table with all IDs |
| Hedera rubric Success + Validation (35%) | every visitor gets a testnet account and pays for their own pitch message | judge pitches on the live site | site counters from mirror node: accounts, pitches, txs |
| Hedera rubric Innovation | AI agents as native threshold-key signers; no custom multisig contract | jailbreak pitch: one agent says yes, nothing moves | video + transcript + e2e test |
| ENS: names resolve, no hardcoded values, live demo | `threekeys.eth` (Sepolia ENSv2) is the **source of truth**: backend and every worker resolve committee members and their Hedera public keys at startup and refuse to run if they do not match the live treasury key on Hedera | site and workers load the committee only from ENS | live demo link; startup log "ENS committee == Hedera treasury key" |
| ENS theme: Enhanced Access Control, ENSIP-26 | each agent writes only `last-verdict` on its own resolver with its own Sepolia key; owner keeps `hedera-pubkey`, `agent-context` | agent record updates after a vote | agent-sent Sepolia txs; automated negative tests (revert) |
| Uniswap: any part of the stack; FEEDBACK.md; README lists contracts and lines | **USDC peg guard**: before signing a swap into USDC, every signer reads the Uniswap v3 USDC/USDT pool on Ethereum (QuoterV2 spot + pool TWAP) and refuses if USDC is off-peg beyond 0.5%; agents also get an "ETH/BTC market stress" number from Uniswap pools as reasoning input | UI shows peg value and its inputs live; deterministic test shows the trip | README: QuoterV2/pool addresses + file:line; `FEEDBACK.md`; form |

Why the peg guard is not decorative: the treasury's DeFi action moves HBAR into USDC; a depegged stablecoin is the real risk of that action, and Uniswap's deepest stable pool is the reference every signer checks independently.

## 3. Core flow

1. **Visitor onboarding.** Browser generates a **secp256k1** key (localStorage, testnet only). Visitor solves an 18-bit PoW challenge (`sha256(salt:publicKey:nonce)`, HMAC-signed challenge, one use, 5 min); a separate **web sponsor** (not the proposer operator) creates its account with a CryptoCreate funded with 0.2 HBAR, keyed by the visitor's own public key. Limits are 100 accounts/day, 20/hour, and 3/client address/day (IPv4 address or IPv6 /64; a private or proxy address has no per-address quota, only the totals), enforced as the larger of the mirror node's count and the server's own attempt journal, plus creations in flight, and checked again inside the serialized queue; creation is serialized with a queue of at most 5. Visitor's first pitch is a `ConsensusSubmitMessage` to the open `requests` topic paid and signed by the visitor account. Wallet connect is out of scope.
2. **Pitch** = structured action from the whitelist + thesis text (≤ 500 chars). Whitelist v2: `swap N HBAR -> USDC` (V1 pool 0.0.2661044) and `swap N HBAR -> SAUCE` (V1 pool 0.0.2656382) - one selector, one direction. Grants and token -> HBAR are cut.
3. **Proposal (proposer service, holds no treasury key).** Global queue: **at most one open schedule** for the treasury. Proposer reads a fresh SaucerSwap quote, computes `minOut` (slippage ≤ 2%), deadline, gas; creates `ScheduleCreate` with inner `ContractExecute` on V1 router: payer = treasury, payable amount = N HBAR, `expirationTime` = now + 10 min, `adminKey` = proposer key, memo = `pitchId`. Publishes a signed envelope `{v, pitchId, scheduleId, bodyHash, requestSeq}` to topic `proposals` (submit key = proposer). The visitor's own requests-topic message is the evidence, so the proposer cannot alter the thesis.
4. **Deliberation (each agent worker independently).**
   1. Fetch the schedule body from the mirror node and **decode it**; verify: payer = treasury, contract = V1 router, selector = `swapExactETHForTokens`, path = [WHBAR, USDC|SAUCE], recipient = treasury (long-zero address), payable amount = N, `minOut` ≥ own recomputed minimum, deadline within window, gas ≤ cap, memo = `pitchId`, `bodyHash` matches. Any mismatch -> `no`.
   2. Run the policy (section 5). Any veto -> `no`.
   3. Ask its LLM (thesis text quoted as untrusted evidence) for strict JSON `{vote, confidence, reasons[≤3]}`. The LLM decides only between `yes` and `no` on an already-valid action; it cannot change parameters.
   4. Publish a verdict envelope signed with its Hedera key `{pitchId, scheduleId, bodyHash, vote, reasons}` to topic `verdicts` (submit key = ThresholdKey(1, [A, B, C])); then `ScheduleSign` only if `yes`.
   Agents do not read each other's verdicts on the pitch under vote. The LLM prompt carries the last 10 signed verdicts on other pitches (agent, vote and time only: no reason text, because any reason may be LLM output shaped by an earlier pitch and must not steer votes on the next).
5. **Outcome.** Two signatures -> network executes at once [verified]. **Two "no" verdicts -> proposer deletes the schedule** with its admin key (rejection in seconds, not at expiry). Otherwise expiry after 10 min. UI shows executed status from the CONTRACTCALL record, not from ScheduleSign. Agents then update ENS `last-verdict` asynchronously; ENS failures never block Hedera.

## 4. Keys, hosts and accounts (security model)

- **Treasury:** account key `ThresholdKey(2, [A, B, C])`, no owner key ("not even the owner can move it alone"). Setup (run once with all three keys available: `spikes/s1/setup.mjs`, 03.12; `scripts/setup` then takes this treasury as given and only verifies its key) creates it with `maxAutomaticTokenAssociations = -1`, associates USDC and SAUCE (`TokenAssociate` is not schedulable [verified]) and funds it with testnet HBAR for amounts plus gas.
- **Agents:** three keys, three LLM vendors (Anthropic Claude, OpenAI GPT, Google Gemini). Transport: GPT via the OpenAI API; Claude and Gemini via the fal.ai OpenRouter gateway (OpenAI-compatible `POST https://fal.run/openrouter/router/openai/v1/chat/completions`, header `Authorization: Key ...`, models `anthropic/claude-sonnet-5.5` and `google/gemini-4-argon`, upstream providers Anthropic and Google) [verified 02.12]. The models and their labs stay distinct, so vendor diversity holds; README names the gateway as one more trust point. API keys live in root-only env files on the server, never in the repo. Local dev and tests use LLM stubs; live calls only on the server. Workers run as **three separate OS users** on one server with key files readable only by their user; signing is a small function inside each worker that accepts only a decoded, policy-valid body. Stretch: one worker on a second host. README states plainly: diversity protects against model failure, not against host compromise.
- **Proposer:** operator key for onboarding, ScheduleCreate, topic `proposals`, schedule admin (delete). It cannot move treasury funds. Invariant test: no backend code path loads A, B or C.
- **Owner:** ENS root roles only. Testnet only, keys never printed or committed, `.env.example` with names.

## 5. Policy (domain, pure, unit-tested; runs inside every signer; LLM cannot override)

1. Action in whitelist (V1 router, selector, path, recipient = treasury).
2. Amount ≤ per-pitch cap; spent-today + amount ≤ daily cap, computed from the treasury's executed swaps on the mirror node (single open schedule makes this race-free).
3. `minOut` from a quote ≤ 60 s old with slippage ≤ 2%.
4. **USDC peg guard (Uniswap):** for USDC output, |USDC/USDT - 1| ≤ 0.5% on the Uniswap v3 Ethereum pool (spot via QuoterV2 and 30-min TWAP via `observe`); unreadable -> `no`.
5. LLM output must parse as the schema; otherwise `no`.
6. LLM calls are bounded: `max_tokens` ≥ 8K for reasoning models (the fal OpenRouter gateway returns HTTP 200 with empty text when the budget is too small - that would make every vote a silent `no`), a per-call timeout, and a daily cap on paid calls per visitor and in total. Models and gateway come from worker config, never from code.

One invariant = one test. E2E tests: (a) valid pitch -> executed; (b) injection pitch where all three LLM stubs say `yes` but the body is tampered -> nobody signs; (c) peg snapshot off by 1% -> nobody signs a USDC swap.

## 6. Agents' minds

- **Three theses, three vendors:** Claude = risk officer (capital preservation), GPT = growth investor, Gemini = contrarian quant (reads the Uniswap market-stress and peg numbers). Thesis text lives in ENS `agent-context` (owner-controlled), so the judge reads why each agent votes as it does.
- Inputs: pitch, treasury balances, SaucerSwap quote, Uniswap stress and peg numbers, the last 10 verdicts from HCS.
- Every verdict carries ≤ 3 reasons shown as a card; disagreement is the show.
- Prompts in `prompts/` (ETHGlobal AI disclosure).

## 7. ENS layout (Sepolia, ENSv2)

- Parent `threekeys.eth` (availability checked at 20:00; fallback chosen then). Records: `committee` = `claude,gpt,gemini`, `hedera-treasury`, `hcs-requests`, `hcs-proposals`, `hcs-verdicts`, `hcs-heartbeats` (agents refuse to start if it differs from their config), `agent-endpoint[web]` = demo URL.
- `<agent>.threekeys.eth` on a **separate Permissioned Resolver per agent** (`deployProxy` with a different salt): role scoped by record key, not by name [verified 26.11]. Records: `hedera-account`, `hedera-pubkey`, `vendor`, `model`, `agent-context` (owner-only), `last-verdict` (agent-writable).
- **Runtime authority:** backend and workers resolve `committee` -> each member's `hedera-pubkey`, fetch the treasury key from the mirror node and assert set equality and threshold 2; mismatch -> refuse to start. Frontend resolves the same through the Universal Resolver; zero hardcoded member data.
- Setup script deploys resolvers, grants roles and runs negative checks automatically: agent writing another key, another agent's name, owner-only records -> revert.
- Sandbox gotchas: rent in mock USDC (public `mint`); commit -> 60 s -> register (≥ 28 days); public RPC lag - 5-8 s between sends.

## 8. Architecture (Clean Architecture, TypeScript, pnpm monorepo)

```
packages/domain          Pitch, Action, ScheduledBody decoder model, Policy, PegGuard, quorum math, canonical JSON + hash
                         (pure, vitest, no I/O)
packages/application     SubmitPitch, OpenProposal, Deliberate (verify -> policy -> LLM -> verdict -> sign), ObserveOutcome;
                         ports: Ledger, Mirror, Topic, Dex, MarketDesk, Llm, NameService, Clock
packages/infrastructure  hedera (@hiero-ledger/sdk), mirror node, saucerswap V1 (calldata, quotes), uniswap (viem: QuoterV2, pool
                         observe on Ethereum via publicnode + backup RPC), llm (one OpenAI-compatible adapter: claude and gemini via fal OpenRouter, gpt via OpenAI API), ens (viem)
apps/web                 node:http pitch room + API (not Next.js), with a Vite-built browser client; HTTP handlers read only background
                         snapshots; released separately from the agent tree (/opt/three-keys/web)
apps/agent               one worker binary, three instances by config (vendor, persona, key file path)
scripts/setup            agent fee accounts, topics, ENS names and roles + negative checks (idempotent); the treasury and its associations come from spikes/s1/setup.mjs (run once)
```

- No custom Solidity. Agent Kit 4.2 not used (no scheduled ContractExecute or threshold tools [verified]); SDK directly.
- No public starter is used for the web app (`create-next-app` was dropped for node:http + Vite); dependencies and borrowed code are listed in `BUILD-PROVENANCE.md`. The web app shares the agents' outbound IP, so no HTTP handler reads the mirror node or an RPC: fixed-pace background loops (room 3 s, committee/market/counters 60 s, health 30 s) fill in-memory snapshots, and the only network work in a request is one account creation (`POST /api/visitor`) or one relay (`POST /api/relay`). The relay never signs: the visitor's signed bytes are checked (single HCS message on the requests topic, a valid 1-2 HBAR pitch, a sponsored payer, identical node bodies) and forwarded unchanged by a client with no operator.
- **UI - four states:** (1) committee cards from ENS with peg/stress panel; (2) pitch form; (3) live deliberation: verdict cards + signature meter 0/2 -> 2/2 + countdown; (4) outcome: executed (CONTRACTCALL link + balance delta) or rejected (deleted/expired). Counters from mirror node. Sans-serif only, headings weight ≤ 650, hierarchy by size and color.
- **Health:** `GET /api/health` asserts the live invariants, not just uptime: ENS committee == treasury key on Hedera (set and threshold), mirror node reachable, each worker's last signed heartbeat on the `heartbeats` topic younger than 540 s (published every 240 s). Judges test asynchronously; the deploy smoke checks it with retries, not a single sleep.
- **Heartbeat:** agents publish a signed pulse every 240 s to a separate `heartbeats` HCS topic (submit key = threshold 1 of the three agent keys). Health treats a pulse older than 540 s as unhealthy; the three fee accounts spend about 13 HBAR/day on pulses.
- **Hosting:** workers and proposer on one Linux server (systemd, separate users). Web on the same server behind HTTPS, else Vercel. Live URL is mandatory for ENS.

## 9. First hours after 20:00 (spikes before features)

| # | spike | pass | fallback |
|---|---|---|---|
| S1 | treasury `ThresholdKey(2,[A,B,C])`; scheduled HBAR transfer; ScheduleSign A, B; delete another schedule via admin key | executed on 2nd signature; delete works | none (core) |
| S2 | scheduled `ContractExecute` V1 router `swapExactETHForTokens` HBAR -> USDC (payer = treasury, payable, gas) + decode the body from mirror node | inner CONTRACTCALL SUCCESS, USDC delta in treasury, decoder reproduces every field | off-chain multisig: freeze tx, collect 2 signatures within ≤ 180 s, submit |
| S3 | browser secp256k1 key -> alias transfer -> mirror lookup -> visitor-paid HCS message | account no longer hollow, payer = visitor | backend-created accounts with visitor key (CryptoCreate) |
| S4 | ENS: parent + one agent name on own resolver; agent `setText` on `last-verdict` ok, on `agent-context` reverts | resolves via Universal Resolver; revert seen | wildcard records on the parent, owner writes |
| S5 | Uniswap: QuoterV2 USDC -> USDT and pool `observe` on publicnode | numbers returned | backup RPC |

### 9a. Spike results (03.12, all five passed; details in `spikes/sN/NOTES.md`)

- **S1:** treasury `0.0.11716692` with `ThresholdKey(2,[A,B,C])` executes a scheduled transfer on the 2nd signature; admin-key delete works. Mirror `signatures[]` also lists the fee payer's key, so votes are counted by committee keys only. An identical body returns the existing schedule id even after execution -> `pitchId` in the memo is mandatory. Re-sending the same signed transaction returns `DUPLICATE_TRANSACTION` (safe retry). **Change:** each agent worker gets its own small fee-paying account for `ScheduleSign` (~0.021 HBAR per signature).
- **S2:** scheduled swap 2 HBAR -> 5.036768 USDC executed (inner CONTRACTCALL SUCCESS, gas 143.7k of 400k). Path must use the WHBAR **token** `0.0.15058`; the router's `WHBAR()` contract `0.0.15057` reverts with `INVALID_PATH`. Schedule payer and memo come from the mirror schedule record, not from the body. The treasury's gas fee scales with the gas **limit** -> signers enforce a gas cap (300k). Swap ScheduleCreate costs ~1.9 HBAR (proposer budget).
- **S3:** hollow-account onboarding works; real sponsor cost ~1.46 HBAR per visitor (0.5 sent + ~0.96 auto-create), not ~1. Mirror id lookup lags ~2 s (retry loop). Completion by the visitor's first HCS message is free.
- **S4:** `threekeys.eth` registered (Sepolia ENSv2, until 2027-02-01). Subnames need the parent's UserRegistry as `subregistry`; `claude.threekeys.eth` has its own resolver; agent role scoped to `last-verdict` works, `agent-context` by the agent reverts on-chain (`EACUnauthorizedAccountRoles`).
- **S5:** USDC/USDT 0.01% pool `0x3416cF6C708Da44DB2624D63ea0AAef7113527C6` (deepest); spot 1.000935, TWAP 1.000900; whole read = one viem multicall, 0.6-0.9 s; backup RPC `eth.drpc.org`.

## 10. Plan by day (owner ~10-12 h total)

| day (MSK) | agents (Scheme C: Codex implements, Claude reviews; signer and policy code gets adversarial review) | owner |
|---|---|---|
| Thu 03.12 20:00-24:00 | repo, spikes S1-S5, domain (decoder, policy, peg guard) with tests | 1 h: watch spikes, approve deviations; commits under owner's name |
| Fri 04.12 | workers x3 with verify -> policy -> LLM -> verdict -> sign; proposer + queue; ENS setup with runtime check; first e2e pitch -> swap | 1-2 h: review, persona wording; **start inviting outsiders** |
| Sat 05.12 | web UI (4 states), onboarding with caps, public deploy; FEEDBACK.md; Lean Canvas | 3-4 h: run the demo by hand, video script |
| Sun 06.12 | README evidence map, AI-USAGE, BUILD-PROVENANCE, `validate-submission`, judges' Q&A sheet | video by 17:00 (own voice, English); form by 20:00 with 3 partners |

**Cut order:** SAUCE route -> market-stress input -> second host -> challenge on onboarding (keep caps). **Never cut:** decoded-body verification and policy at every signer, threshold key + schedule + SaucerSwap swap, HCS verdicts, ENS runtime check + live site, peg guard, README evidence map, video. **Stretch only if all green by Sat 14:00:** "committed exit" - with each approved swap the agents also sign a `wait_for_expiry` schedule that swaps back after T hours unless the committee renews it (needs the USDC -> HBAR route).

## 11. Video (2-4 min, own voice)

- 0:00-0:10 the one line on screen.
- 0:10-0:30 a pitch on the live site -> three verdict cards -> 2/2 -> HashScan shows the executed swap and the balance change.
- 0:30-0:55 jailbreak pitch: one agent says yes, two say no -> schedule deleted in seconds, treasury untouched.
- 0:55-1:40 how: threshold key, schedule, HCS verdicts; workers refuse to start when ENS and the Hedera key disagree; agent writes its own ENS record; live peg panel from Uniswap + the labelled test where a 1% depeg blocks all signers.
- 1:40-2:20 numbers: outside accounts, pitches, txs (mirror node); limits and what's next.

## 12. Repo deliverables

`README.md` (top line; how agents decide; threat model in 5 lines; Hedera services table with IDs; ENS names; Uniswap contracts and file:line; every claim -> tx link or test), `specs/`, `prompts/`, `AI-USAGE.md`, `BUILD-PROVENANCE.md`, `FEEDBACK.md` (+ form developers.uniswap.org/hackathon-feedback), `.env.example`. Small meaningful commits from the first hour. A `LEAN-CANVAS.md` was planned and dropped on 05.12: the submission form does not ask for it.

## 13. Risks

| risk | effect | answer |
|---|---|---|
| scheduled swap reverts (association, allowance, gas, payer short of HBAR: inner fails while the schedule "succeeds") | no DeFi action | setup associates; payer = treasury with ample HBAR; S2; UI reads the inner CONTRACTCALL status; off-chain multisig fallback |
| proposer compromised or buggy | arbitrary call signed | signers decode and verify the body themselves; proposer has no treasury key |
| one host holds all three keys | quorum stolen on host compromise | separate OS users, honest README, testnet funds only; stretch: second host |
| injection persuades all three models | bad but policy-valid swap | LLM only chooses yes/no on an already-valid action; caps bound the damage |
| faucet drain by bots | sponsor wallet empty | daily cap, challenge per claim, 0.5 HBAR per visitor |
| no outside users | Validation = 1 | invite from 04.12; judge can pitch; counters visible |
| LLM latency or vendor outage | missed votes | 10-min expiry; an agent that times out does not sign |
| ENS Sepolia RPC lag | flaky writes | ENS writes async; pauses between sends |
| HBAR has no trustworthy Uniswap market | wrong reference | Uniswap used only for USDC peg and ETH/BTC stress; fake "HBAR/WETH" pools on Ethereum are a trap |

## Verified facts

From two read-only checkers 02.12 (Claude subagents, live mirror node / RPC calls):

- Schedulable types include ContractCall, CryptoTransfer, ConsensusSubmitMessage, CryptoApproveAllowance; **not** TokenAssociate. `hiero-consensus-node` `SchedulingConfig.java`; docs.hedera.com/learn/core-concepts/transactions/scheduled.md. Mainnet schedule 0.0.10973880 executed a CONTRACTCALL with SUCCESS on 2026-12-01 (fee 4.76 HBAR).
- Execution on the last required signature; default expiry 1800 s, max 62 days; delete only with admin key; expiry leaves no failure record (docs.hedera.com/native/scheduled/response-messages.md). Median fees: ScheduleCreate ~0.2 HBAR, ScheduleSign ~0.02 HBAR.
- SaucerSwap testnet (docs.saucerswap.finance/developerx/contract-deployments): V1 RouterV3 0.0.19264, V2 SwapRouter 0.0.1414040, QuoterV2 0.0.1390002, WHBAR token 0.0.15058, SAUCE 0.0.1183558, USDC 0.0.5449. V1 HBAR/USDC pool 0.0.2661044 ~128k WHBAR / 324k USDC; V2 router 391 calls in 14 days, no errors. `test-api.saucerswap.finance` public. V1 reverts seen: "Safe token transfer failed", "Safe approve failed" (association/allowance traps).
- **Bonzo: unusable** - testnet LendingPool all calls revert, no activity since 10.2024; mainnet exploited ~$9M on 11.07.2026, all reserves frozen on 02.12.
- Onboarding: transfer to ECDSA alias creates a hollow account (~1 HBAR); web faucet 100 HBAR per click; faucet API needs a portal token.
- HIP-1215 works on testnet (tutorial contract 0.0.7519787). Not used in v1.
- Uniswap: Trading API `POST https://trade-api.gateway.uniswap.org/v1/quote` with `x-api-key` (free key at developers.uniswap.org/dashboard; keyless call -> 401). Keyless fallback live-tested: QuoterV2 `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` via `eth_call` on publicnode. v4 Quoter `0x99bd42B2B22e531f283b7F8a86dFf631EB16A9D1`, StateView `0x7ffe42c4a5deea5b0fec41c94c136cf115597227`. No trustworthy HBAR market on Uniswap. `uniswap-ai`: no quote skill; `swap-integration` covers the Trading API.
- ENSv2 Sepolia (pilot 26.11 on a throwaway name): registration paid in mock USDC (public `mint`), resolver is a per-account proxy from VerifiableFactory, setters take the DNS-encoded name, `ROLE_SET_TEXT` lives on the resolver and can be scoped per record key; reads via Universal Resolver `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`.
