# Build provenance

Everything in this repository was written after the hackathon start (03.12.2026 20:00 MSK), except the spec in `specs/` (planning document, no code).

| What | Source | Where |
|---|---|---|
| Vite | client bundle for `apps/web` | `apps/web/vite.config.ts` |
| `@noble/hashes` | browser proof-of-work SHA-256 | `apps/web/src/client/visitor.ts` |
| happy-dom | DOM for the client render tests (dev only) | `apps/web/src/client/render.test.ts` |
| create-next-app | not used | node:http + Vite architecture |
