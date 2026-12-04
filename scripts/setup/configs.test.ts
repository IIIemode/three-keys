import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig as parseAgent } from "../../apps/agent/src/main.js";
import { parseConfig as parseProposer, proposerParametersValid } from "../../apps/proposer/src/main.js";
import type { MirrorPort, NameServicePort } from "@three-keys/application";
import { startup as agentStartup } from "../../apps/agent/src/main.js";
import { generateConfigs } from "./configs.js";

describe("deployment config generator", () => {
  it("writes parseable configs that pass offline agent startup and proposer parameters", async () => {
    const out = await mkdtemp(join(tmpdir(), "three-keys-configs-"));
    const deploy = JSON.parse(await readFile(join(process.cwd(), "deploy", "testnet.json"), "utf8")); deploy.topics.heartbeats = "0.0.99"; deploy.webSponsor = "0.0.88";
    const fixture = join(out, "testnet.json"); await writeFile(fixture, JSON.stringify(deploy));
    await generateConfigs(out, fixture); await generateConfigs(out, fixture);
    const parsedAgents = [];
    for (const label of ["claude", "gpt", "gemini"]) {
      const raw = await readFile(join(out, `agent-${label}.json`), "utf8"); const config = parseAgent(raw);
      expect(config.llm.model).toBeTruthy(); expect(config.keyPath).toContain("/etc/three-keys/keys/"); expect(raw.toLowerCase()).not.toContain("authheadervalue");
      expect(config.topics.heartbeats).toBe("0.0.99"); expect(config.heartbeatIntervalSec).toBe(240);
      parsedAgents.push(config);
    }
    const proposer = parseProposer(await readFile(join(out, "proposer.json"), "utf8"));
    expect(proposerParametersValid(proposer)).toBe(true);
    expect(proposer.visitorSponsorAccountIds).toEqual(["0.0.88"]); expect(proposer.maxSchedulesPerHour).toBe(8);
    expect({ perPitchCapTinybar: proposer.policy.perPitchCapTinybar, dailyCapTinybar: proposer.dailyCapTinybar, minPitchTinybar: proposer.minPitchTinybar, maxSchedulesPerDay: proposer.maxSchedulesPerDay, scheduleLifetimeSec: proposer.scheduleLifetimeSec, gas: proposer.gas, innerMaxFeeTinybar: proposer.innerMaxFeeTinybar, proposerSlippageBps: proposer.proposerSlippageBps }).toEqual({ perPitchCapTinybar: 200_000_000n, dailyCapTinybar: 2_000_000_000n, minPitchTinybar: 100_000_000n, maxSchedulesPerDay: 30, scheduleLifetimeSec: 540, gas: 300_000n, innerMaxFeeTinybar: 100_000_000n, proposerSlippageBps: 100 });
    const key = (n: string) => `02${n.repeat(64)}`;
    const topics = parsedAgents[0]!.topics;
    const names: NameServicePort = { readCommittee: async () => ({ treasuryAccountId: parsedAgents[0]!.treasuryId, topics, members: parsedAgents.map((config, index) => ({ name: config.agent, label: config.agent, hederaPubkey: key(String(index + 1)), hederaAccount: "0.0.1", vendor: "x", model: config.llm.model, agentContext: "x" })) }) };
    const mirror: MirrorPort = { getSchedule: async () => null, listOpenTreasurySchedules: async () => [], treasuryOutflowLast24hTinybar: async () => 0n, treasuryBalanceTinybar: async () => 0n, accountBalanceTinybar: async () => 0n, accountIdByEvmAddress: async () => null, accountKey: async () => ({ kind: "threshold", threshold: 2, keys: parsedAgents.map((_config, index) => key(String(index + 1))) }), topicSubmitKey: async () => proposer.proposerPublicKey, topicMessagesAfter: async () => [], topicMessagesPage: async () => [], latestTopicMessages: async () => [], topicHeadSequence: async () => 0, topicMessage: async () => null, payerWasCreatedBy: async () => true, transactionById: async () => null, scheduledInnerResult: async () => null, latestTransactionTimestamp: async () => 0n, simulateContractCall: async () => ({ ok: true }) };
    for (const [index, config] of parsedAgents.entries()) expect(await agentStartup(config, { names, mirror, agentPublicKey: key(String(index + 1)), log: () => {} })).toMatchObject({ ok: true });
  });
});
