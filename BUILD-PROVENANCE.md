# Build provenance

Everything in this repository was written after the hackathon start (03.12.2026 20:00 MSK), except the spec in `specs/` (planning document, no code).

| What | Source | Where |
|---|---|---|
| `@hiero-ledger/sdk` | Hedera transactions: schedule create and sign, HCS messages, account create, relay decoding; also signs in the browser | `packages/infrastructure/src/hedera/`, `packages/infrastructure/src/web/`, `apps/web/src/client/visitor.ts` |
| `viem` | Ethereum reads and writes: ENS records, Uniswap QuoterV2 and TWAP, the agents' `last-verdict` ENS writes | `packages/infrastructure/src/ens/`, `packages/infrastructure/src/uniswap/marketDesk.ts` |
| `@noble/curves` | secp256k1 check of a visitor's public key before an account is sponsored | `packages/domain/src/visitor.ts` |
| Vite | client bundle for `apps/web` | `apps/web/vite.config.ts` |
| `@noble/hashes` | browser proof-of-work SHA-256 | `apps/web/src/client/visitor.ts` |
| happy-dom | DOM for the client render tests (dev only) | `apps/web/src/client/render.test.ts` |
| TypeScript, vitest, `@types/node` | build and tests (dev only) | `tsconfig.base.json`, `vitest.config.ts` |
| create-next-app | not used | node:http + Vite architecture |
