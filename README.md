# Three Keys

> **Three AIs from three labs hold a 2-of-3 key to a Hedera treasury. Convince two of them and the network pays. One jailbroken agent can't move a cent.**

Built during ETHGlobal Agentic Markets (03-06.12.2026). Work in progress: the spec is in [`specs/three-keys.md`](specs/three-keys.md); the evidence map (transaction links, contract addresses, tests) grows here as features land.

- How AI was used: [`AI-USAGE.md`](AI-USAGE.md)
- Starters and borrowed code: [`BUILD-PROVENANCE.md`](BUILD-PROVENANCE.md)

## Live demo

`<DEMO_URL>` is a public testnet pitch room. It creates a capped testnet account in the visitor's browser, then relays only the visitor-signed HCS request. The private key and signature never leave that browser. Onboarding is limited to 30 accounts per day, 6 per hour, and 3 per IP/day; pitches are limited to 1–2 HBAR. `GET /api/health` reports live ENS, mirror, heartbeat, and balance checks; a non-200 response is an unhealthy room.
