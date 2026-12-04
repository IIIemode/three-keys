import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadProposerFacts, parseConfig } from "./config.js";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const committed = async () => JSON.parse(await readFile(`${root}deploy/web.json`, "utf8")) as Record<string, unknown>;
const parse = (value: Record<string, unknown>) => parseConfig(JSON.stringify(value));

describe("web config", () => {
  it("accepts the committed deploy/web.json with the production values", async () => {
    const config = parseConfig(await readFile(`${root}deploy/web.json`, "utf8"));
    expect(config).toMatchObject({ sponsorAccountId: "0.0.11724508", operatorAccountId: "0.0.11597533", bindHost: "172.20.0.1", bindPort: 8795, publicUrl: "https://threekeys.deven8n.com", sponsorKeyPath: "/etc/three-keys/keys/web/hedera.key", dataDir: "/var/lib/three-keys/web", powBits: 18, accountsPerDay: 30, accountsPerHour: 6, accountsPerIpPerDay: 3, visitorInitialHbar: "0.2" });
    expect(config.proposerConfigPath).toBe("/opt/three-keys/web/deploy/proposer.json");
  });
  it("names the field of a missing or malformed value", async () => {
    const base = await committed();
    expect(() => parse({ ...base, mirrorUrl: "http://plain.example" })).toThrow("invalid mirrorUrl");
    expect(() => parse({ ...base, sponsorAccountId: "0.0.0" })).toThrow("invalid sponsorAccountId");
    expect(() => parse({ ...base, bindPort: 70_000 })).toThrow("invalid bindPort");
    expect(() => parse({ ...base, powBits: -1 })).toThrow("invalid powBits");
    expect(() => parse({ ...base, accountsPerHour: "6" })).toThrow("invalid accountsPerHour");
    expect(() => parse({ ...base, pitchMinTinybar: "300000000" })).toThrow("pitch minimum exceeds maximum");
    expect(() => parse({ ...base, trustedProxies: ["not an ip"] })).toThrow("invalid trustedProxies");
    expect(() => parse({ ...base, dataDir: undefined })).toThrow("invalid dataDir");
  });
  it("requires the per-payer daily pitch limit to be a positive integer", async () => {
    const base = await committed();
    for (const bad of [undefined, 0, -1, 2.5, "3"]) expect(() => parse({ ...base, maxProposalsPerPayerPerDay: bad }), String(bad)).toThrow("invalid maxProposalsPerPayerPerDay");
    expect(parse({ ...base, maxProposalsPerPayerPerDay: 3 }).maxProposalsPerPayerPerDay).toBe(3);
  });
  // maxSchedulesPerDay and maxSchedulesPerHour are not in web.json at all: loadProposerFacts reads them from proposer.json, one source.
  it("carries the same limits as the proposer's committed config, so the page never promises what the proposer does not enforce", async () => {
    const web = await committed(); const proposer = JSON.parse(await readFile(`${root}deploy/proposer.json`, "utf8")) as Record<string, any>;
    expect({ maxProposalsPerPayerPerDay: web.maxProposalsPerPayerPerDay, pitchMinTinybar: web.pitchMinTinybar, pitchMaxTinybar: web.pitchMaxTinybar }).toEqual({ maxProposalsPerPayerPerDay: proposer.maxProposalsPerPayerPerDay, pitchMinTinybar: proposer.minPitchTinybar, pitchMaxTinybar: proposer.policy.perPitchCapTinybar });
  });
});

describe("proposer facts", () => {
  it("reads the room limits, peg limit and token ids from the proposer's committed config", async () => {
    const facts = await loadProposerFacts("deploy/proposer.json", root);
    expect(facts.limits).toEqual({ maxSchedulesPerHour: 8, maxSchedulesPerDay: 30, dailyCapTinybar: 2_000_000_000n, minPitchTinybar: 100_000_000n });
    expect(facts.maxPegDeviationBps).toBe(50); expect(facts.tokens).toEqual([{ symbol: "USDC", tokenId: "0.0.5449" }, { symbol: "SAUCE", tokenId: "0.0.1183558" }]);
  });
  it("fails on a proposer config without limits", async () => {
    await expect(loadProposerFacts("deploy/web.json", root)).rejects.toThrow();
  });
});
