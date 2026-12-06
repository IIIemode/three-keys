import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadProposerFacts, parseConfig, quotaExemptions, requestAgeSec, type ProposerFacts } from "./config.js";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const committed = async () => JSON.parse(await readFile(`${root}deploy/web.json`, "utf8")) as Record<string, unknown>;
const parse = (value: Record<string, unknown>) => parseConfig(JSON.stringify(value));

describe("web config", () => {
  it("accepts the committed deploy/web.json with the production values", async () => {
    const config = parseConfig(await readFile(`${root}deploy/web.json`, "utf8"));
    expect(config).toMatchObject({ sponsorAccountId: "0.0.11724508", operatorAccountId: "0.0.11597533", bindHost: "172.20.0.1", bindPort: 8795, publicUrl: "https://threekeys.deven8n.com", sponsorKeyPath: "/etc/three-keys/keys/web/hedera.key", dataDir: "/var/lib/three-keys/web", powBits: 18, accountsPerDay: 200, accountsPerHour: 40, accountsPerIpPerDay: 3, visitorInitialHbar: "0.2" });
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
    expect(() => parse({ ...base, quotaExemptPath: "web-quota-exempt.json" })).toThrow("invalid quotaExemptPath");
  });
  // maxSchedulesPerDay, maxSchedulesPerHour and maxProposalsPerPayerPerDay are not in web.json at all: loadProposerFacts reads them from the deployed proposer.json, one source.
  it("carries the same limits as the proposer's committed config, so the page never promises what the proposer does not enforce", async () => {
    const web = await committed(); const proposer = JSON.parse(await readFile(`${root}deploy/proposer.json`, "utf8")) as Record<string, any>;
    expect(web.maxProposalsPerPayerPerDay).toBeUndefined();
    expect({ pitchMinTinybar: web.pitchMinTinybar, pitchMaxTinybar: web.pitchMaxTinybar }).toEqual({ pitchMinTinybar: proposer.minPitchTinybar, pitchMaxTinybar: proposer.policy.perPitchCapTinybar });
  });
});

describe("proposer facts", () => {
  it("reads the room limits, peg limit and token ids from the proposer's committed config", async () => {
    const facts = await loadProposerFacts("deploy/proposer.json", root);
    expect(facts.limits).toEqual({ maxSchedulesPerHour: 20, maxSchedulesPerDay: 100, dailyCapTinybar: 2_000_000_000n, minPitchTinybar: 100_000_000n, maxProposalsPerPayerPerDay: 3, maxRequestAgeSec: 300 });
    expect(facts.maxPegDeviationBps).toBe(50); expect(facts.tokens).toEqual([{ symbol: "USDC", tokenId: "0.0.5449" }, { symbol: "SAUCE", tokenId: "0.0.1183558" }]);
  });
  it("refuses a proposer config whose per-account daily pitch limit is not a positive integer", async () => {
    const good = JSON.parse(await readFile(`${root}deploy/proposer.json`, "utf8")) as Record<string, unknown>;
    const dir = await mkdtemp(join(tmpdir(), "tk-proposer-"));
    for (const bad of [0, -1, 2.5, "3", undefined]) {
      const path = join(dir, "proposer.json"); await writeFile(path, JSON.stringify({ ...good, maxProposalsPerPayerPerDay: bad }));
      await expect(loadProposerFacts(path, root), String(bad)).rejects.toThrow("proposer config maxProposalsPerPayerPerDay is invalid");
    }
  });
  it("fails on a proposer config without limits", async () => {
    await expect(loadProposerFacts("deploy/web.json", root)).rejects.toThrow();
  });
});

describe("quota exemptions", () => {
  const proxies = ["172.20.0.0/16"];
  const file = async (content: string) => { const path = join(await mkdtemp(join(tmpdir(), "tk-exempt-")), "exempt.json"); await writeFile(path, content); return path; };

  it("adds the addresses of the server-side file to the trusted proxies", async () => {
    const quotaExemptPath = await file(JSON.stringify({ addresses: ["203.0.113.7", "2001:db8::/64"] }));
    expect(await quotaExemptions({ trustedProxies: proxies, quotaExemptPath })).toEqual(["172.20.0.0/16", "203.0.113.7", "2001:db8::/64"]);
  });
  it("treats a missing file, or no path at all, as no exemption", async () => {
    expect(await quotaExemptions({ trustedProxies: proxies, quotaExemptPath: join(tmpdir(), "tk-exempt-absent", "exempt.json") })).toEqual(proxies);
    expect(await quotaExemptions({ trustedProxies: proxies })).toEqual(proxies);
  });
  it("stops the start on a malformed file without echoing its contents", async () => {
    for (const content of ["203.0.113.7", JSON.stringify({ addresses: "203.0.113.7" }), JSON.stringify({ addresses: ["203.0.113.300"] }), JSON.stringify({ addresses: ["203.0.113.7/33"] }), JSON.stringify({ addresses: [7] })]) {
      const failure = quotaExemptions({ trustedProxies: proxies, quotaExemptPath: await file(content) });
      await expect(failure).rejects.toThrow(/^quota exemption file is (not JSON|invalid)$/);
      await expect(failure).rejects.not.toThrow(/203\.0\.113/);
    }
    await expect(quotaExemptions({ trustedProxies: proxies, quotaExemptPath: tmpdir() })).rejects.toThrow("quota exemption file is unreadable");
  });
  it("ships an empty example and points the committed config at a path outside the repository", async () => {
    expect(JSON.parse(await readFile(`${root}deploy/web-quota-exempt.example.json`, "utf8"))).toEqual({ addresses: [] });
    expect((await committed()).quotaExemptPath).toBe("/etc/three-keys/web-quota-exempt.json");
  });
});

describe("request age", () => {
  const facts = (maxRequestAgeSec: number) => ({ limits: { maxRequestAgeSec } }) as unknown as ProposerFacts;
  it("is the proposer's value, and the web refuses to start when its own copy differs, so the room never misstates the queue", () => {
    expect(requestAgeSec({ maxRequestAgeSec: 300 }, facts(300))).toBe(300);
    expect(() => requestAgeSec({ maxRequestAgeSec: 300 }, facts(600))).toThrow(/maxRequestAgeSec differs/);
  });
});
