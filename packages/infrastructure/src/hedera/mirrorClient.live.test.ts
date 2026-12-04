import { describe, expect, it } from "vitest";
import { MirrorClient } from "./mirrorClient.js";

// Contract check of request forms against the real testnet mirror (fakes only echo what the code builds).
// Opt-in: THREE_KEYS_LIVE=1 pnpm vitest run packages/infrastructure/src/hedera/mirrorClient.live.test.ts
const live = process.env.THREE_KEYS_LIVE === "1";
// A real topic created by scripts/setup (deploy/testnet.json `topics.proposals`).
const PROPOSALS = "0.0.11719240";
// The testnet treasury (deploy/testnet.json `treasury`): its debits are the policy's daily cap.
const TREASURY = "0.0.11716692";

describe.skipIf(!live)("mirror request forms (live testnet)", () => {
  const mirror = new MirrorClient("https://testnet.mirrornode.hedera.com");
  it("reads a topic from cursor 0 (the mirror rejects sequencenumber=gt:0 with 400)", async () => {
    await expect(mirror.topicMessagesAfter(PROPOSALS, 0)).resolves.toBeInstanceOf(Array);
  }, 30_000);
  it("reads the topic head", async () => {
    expect(await mirror.topicHeadSequence(PROPOSALS)).toBeGreaterThanOrEqual(0);
  }, 30_000);
  it("filters treasury debits with type=debit: the mirror accepts it and returns only rows that debit the account", async () => {
    await expect(mirror.treasuryDebitsLast24h(TREASURY, BigInt(Math.floor(Date.now() / 1000)))).resolves.toBeInstanceOf(Array);
    const body = await (await fetch(`https://testnet.mirrornode.hedera.com/api/v1/transactions?account.id=${TREASURY}&type=debit&limit=25`)).json() as { transactions: Array<{ transfers: Array<{ account: string; amount: number }> }> };
    expect(body.transactions.length).toBeGreaterThan(0);
    for (const transaction of body.transactions) expect(transaction.transfers.some((transfer) => transfer.account === TREASURY && transfer.amount < 0)).toBe(true);
  }, 30_000);
});
