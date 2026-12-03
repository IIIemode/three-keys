import { describe, expect, it } from "vitest";
import type { NameServicePort, MirrorPort } from "@three-keys/application";
import type { PolicyConfig } from "@three-keys/domain";
import { startup } from "./main.js";

const key = (n: string) => `02${n.repeat(64)}`;
const address = (n: string) => `0x${n.repeat(40)}`;
const config: PolicyConfig = { treasuryAccountId: "0.0.999", treasuryEvmAddress: address("a"), routerEvmAddress: address("b"), swapSelector: "0x7ff36ab5", whbarEvmAddress: address("c"), tokenEvmAddress: { USDC: address("d"), SAUCE: address("e") }, perPitchCapTinybar: 1_000n, dailyCapTinybar: 10_000n, maxSlippageBps: 200, maxQuoteAgeMs: 60_000, maxDeadlineWindowSec: 900, maxGas: 2_000_000n, maxTxFeeTinybar: 200_000_000n, maxPegDeviationBps: 50, maxPegAgeMs: 120_000, maxScheduleLifetimeSec: 600 };
const names: NameServicePort = { readCommittee: async () => ({ members: ["1", "2", "3"].map((n) => ({ name: n, label: n, hederaPubkey: key(n), hederaAccount: "0.0.1", vendor: "x", model: "x", agentContext: "x" })), treasuryAccountId: "0.0.999", topics: { requests: "0.0.1", proposals: "0.0.2", verdicts: "0.0.3" } }) };
const mirror: MirrorPort = { getSchedule: async () => null, listOpenTreasurySchedules: async () => [], treasuryOutflowLast24hTinybar: async () => 0n, accountIdByEvmAddress: async () => null, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: [key("4"), key("5"), key("6")] }) };

describe("agent startup", () => {
  it("refuses an ENS committee mismatch before worker startup", async () => expect((await startup({ policy: config, parentEnsName: "threekeys.eth", treasuryId: "0.0.999" }, { names, mirror, log: () => {} })).reason).toBe("committee"));
  it("refuses invalid policy config before ENS reads", async () => {
    let reads = 0; const result = await startup({ policy: { ...config, maxQuoteAgeMs: 60_001 }, parentEnsName: "threekeys.eth", treasuryId: "0.0.999" }, { names: { readCommittee: async () => { reads += 1; return names.readCommittee("x"); } }, mirror, log: () => {} });
    expect(result.reason).toBe("policy"); expect(reads).toBe(0);
  });
});
