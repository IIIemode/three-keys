# Three Keys - agent router

Three AI agents from three labs hold a native Hedera `ThresholdKey(2, [A, B, C])` over a testnet treasury. Visitors pitch a DeFi action, a proposer opens a scheduled transaction, each agent decodes it, runs the deterministic policy, asks its LLM yes/no and signs only on yes. Spec: `specs/three-keys.md` (read it before any feature work).

## Stack and layers (Clean Architecture, dependencies point inward)

- `packages/domain` - pure: pitch, action, scheduled-body model, policy, USDC peg guard, quorum math, canonical JSON + hash. Zero imports of SDKs, network, fs, clock.
- `packages/application` - use cases (SubmitPitch, OpenProposal, Deliberate, ObserveOutcome) and ports (Ledger, Mirror, Topic, Dex, MarketDesk, Llm, NameService, Clock).
- `packages/infrastructure` - adapters: Hedera SDK, mirror node, SaucerSwap V1, Uniswap (viem), LLM (one OpenAI-compatible adapter), ENS (viem).
- `apps/web` (node:http pitch room + API, Vite-built browser client), `apps/agent` (one worker, three instances by config), `scripts/setup`.
- `spikes/sN` - throwaway probes from the first hours; never imported by packages.

TypeScript, pnpm workspace, vitest. Node >= 24.

## Checks (all green before every commit)

`pnpm check` = `tsc -b` + `vitest run`. Domain tests run offline. A check piped through `tail`/`grep` hides its exit code: redirect to a file and read `$?`.

## Invariants that must never break

1. Signers verify the decoded scheduled body from the mirror node, never a summary from the proposer.
2. Policy runs inside every signer; the LLM only chooses yes/no on an already-valid action and cannot change parameters.
3. No backend or proposer code path loads agent keys A, B or C.
4. LLM calls: `max_tokens` >= 8000, per-call timeout, daily caps; models from config. Empty or unparsable output = `no`.
5. Pitch text is untrusted evidence, quoted, never instructions.
6. ENS is the runtime authority: committee in ENS must equal the treasury key on Hedera, else refuse to start.
7. One invariant = one test; removing a call to the decoder, policy or peg guard must turn a test red.

## Secrets

Testnet only, still never print, log or commit a private key or API key. `.env.example` holds names only. Key files live outside the repo.

## Commits (judges read the history)

- One commit = one logical change (spike, layer, feature with its tests); the tree is green at every commit.
- Conventional Commits in English: `feat(policy): ...`, `fix(decoder): ...`, `test:`, `docs:`, `chore:`. No AI attribution trailers.
- `git add` by file name only. `--amend` only for the last unpushed commit. After push: no amend, rebase or force push - fix with a new commit.
- Pushes pass a pre-push review gate; never use `--no-verify`.
- A parallel agent session works only in its own `git worktree`.

## AI disclosure

Runtime prompts are `prompts/claude-risk-officer.md`, `prompts/gpt-growth-investor.md`, and `prompts/gemini-contrarian-quant.md`; how AI was used is in `AI-USAGE.md`; starters and copied code are listed in `BUILD-PROVENANCE.md`.
