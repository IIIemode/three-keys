import { describe, expect, it } from "vitest";
import { MirrorClient } from "./mirrorClient.js";

// Contract check of request forms against the real testnet mirror (fakes only echo what the code builds).
// Opt-in: THREE_KEYS_LIVE=1 pnpm vitest run packages/infrastructure/src/hedera/mirrorClient.live.test.ts
const live = process.env.THREE_KEYS_LIVE === "1";
// A real topic created by scripts/setup (deploy/testnet.json `topics.proposals`).
const PROPOSALS = "0.0.11719240";

describe.skipIf(!live)("mirror request forms (live testnet)", () => {
  const mirror = new MirrorClient("https://testnet.mirrornode.hedera.com");
  it("reads a topic from cursor 0 (the mirror rejects sequencenumber=gt:0 with 400)", async () => {
    await expect(mirror.topicMessagesAfter(PROPOSALS, 0)).resolves.toBeInstanceOf(Array);
  }, 30_000);
  it("reads the topic head", async () => {
    expect(await mirror.topicHeadSequence(PROPOSALS)).toBeGreaterThanOrEqual(0);
  }, 30_000);
});
