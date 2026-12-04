# Three Keys

> **Three AIs from three labs hold a 2-of-3 key to a Hedera treasury. Convince two of them and the network pays. One jailbroken agent can't move a cent.**

Built during ETHGlobal Agentic Markets (03-06.12.2026). Work in progress: the spec is in [`specs/three-keys.md`](specs/three-keys.md); the evidence map (transaction links, contract addresses, tests) grows here as features land.

- How AI was used: [`AI-USAGE.md`](AI-USAGE.md)
- Starters and borrowed code: [`BUILD-PROVENANCE.md`](BUILD-PROVENANCE.md)

## Live demo

<https://threekeys.deven8n.com> is a public testnet pitch room. No wallet is needed: the visitor's key is generated and kept in their browser. The visitor's private key never leaves the browser; the server only relays bytes the visitor already signed and cannot alter them.

1. **Account.** The browser solves an 18-bit proof of work, then a separate web sponsor creates a testnet account (0.2 HBAR) for the visitor's own public key. Limits: 30 accounts per day and 6 per hour in total (each creation attempt counts, and never fewer than the mirror node shows), and 3 per day for each client address (an IPv4 address, or an IPv6 /64). A client that reaches the server only through a private or proxy address has no per-address quota, only the totals.
2. **Pitch.** A swap of 1-2 HBAR into USDC or SAUCE plus a thesis of up to 500 characters is signed in the browser and submitted to the `requests` HCS topic through `POST /api/relay`, which checks the bytes and forwards them unchanged (no operator key, one message, a sponsored payer, an in-range amount).
3. **Vote.** The page shows the three agents' verdict cards (reasons, HashScan links), the signature meter 0/2 to 2/2, the countdown and the outcome - executed only when the inner CONTRACTCALL returned `SUCCESS`. Only one pitch is open at a time. The proposer opens at most 8 schedules per hour and 30 per day for all visitors together, and the treasury spends at most 20 HBAR per rolling 24 hours, counted as the policy counts it: every treasury debit on the mirror node, swap value plus execution fees. The page shows these limits; when one is used up, the form pauses and tells you when the next slot opens.
4. **Health.** `GET /api/health` checks live invariants: the ENS committee equals the treasury's 2-of-3 key, the mirror node is fresh, each agent's signed heartbeat is younger than 540 s, and balances (sponsor, proposer operator, agent fee accounts, treasury) are above their floors. Any failure answers 503 with the failing check.

The web app serves snapshots filled by fixed-pace background loops and does not read the mirror node or RPCs from a request handler (it shares an outbound IP with the agents). The one exception is account creation: after every check has passed, and inside a queue of at most five, it first settles any unfinished attempt for that key. The creation transaction's id is stored before it is sent, and a retry asks the mirror node about that exact transaction: on `SUCCESS` it gets the same account back, on a recorded failure it may create again, and while the mirror node has no record yet (up to 180 s, the most a transaction can stay valid with a safety margin) it gets a 503 "still settling" instead of a second payment. The demo page saves its key in the browser before it asks for an account and reuses it on every retry, so a retry with the same key does not pay for a second account; a client that sends a fresh key each time gets a new account each time, by design. Account limits also fail closed: if the sponsor's creation counts cannot be loaded, or the last good read is older than ten minutes, onboarding answers 503.
