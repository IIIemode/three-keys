import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { parseIp, type RoomLimitConfig } from "@three-keys/domain";

export type WebConfig = {
  parentEnsName: string; mirrorUrl: string; ensRpcUrl: string; ensBackupRpcUrl: string; ethereumPrimaryRpc: string; ethereumBackupRpc: string;
  sponsorAccountId: string; sponsorKeyPath: string; operatorAccountId: string; dataDir: string; bindHost: string; bindPort: number; publicUrl: string; trustedProxies: string[];
  visitorInitialHbar: string; accountsPerDay: number; accountsPerHour: number; accountsPerIpPerDay: number; powBits: number;
  pitchMinTinybar: string; pitchMaxTinybar: string; maxRequestAgeSec: number; relayPerIpPerHour: number; heartbeatMaxAgeSec: number;
  sponsorMinHbar: number; operatorMinHbar: number; feeAccountMinHbar: number; proposerConfigPath: string; quotaExemptPath?: string;
};

const strings = ["parentEnsName", "mirrorUrl", "ensRpcUrl", "ensBackupRpcUrl", "ethereumPrimaryRpc", "ethereumBackupRpc", "sponsorAccountId", "sponsorKeyPath", "operatorAccountId", "dataDir", "bindHost", "publicUrl", "visitorInitialHbar", "proposerConfigPath"] as const;
const counts = ["accountsPerDay", "accountsPerHour", "accountsPerIpPerDay", "relayPerIpPerHour", "maxRequestAgeSec", "heartbeatMaxAgeSec", "sponsorMinHbar", "operatorMinHbar", "feeAccountMinHbar"] as const;
const urls = ["mirrorUrl", "ensRpcUrl", "ensBackupRpcUrl", "ethereumPrimaryRpc", "ethereumBackupRpc"] as const;

/** Validates a hand-written config at start; a typo must stop the process, not become a runtime surprise. */
export function parseConfig(raw: string): WebConfig {
  const value = JSON.parse(raw) as Record<string, unknown>;
  for (const key of strings) if (typeof value[key] !== "string" || value[key] === "") throw new Error(`invalid ${key}`);
  for (const key of counts) if (!Number.isSafeInteger(value[key]) || (value[key] as number) < 0) throw new Error(`invalid ${key}`);
  for (const key of urls) if (!/^https:\/\/[^\s]+$/.test(value[key] as string)) throw new Error(`invalid ${key}`);
  if (!Number.isSafeInteger(value.bindPort) || (value.bindPort as number) < 1 || (value.bindPort as number) > 65535) throw new Error("invalid bindPort");
  if (!Number.isSafeInteger(value.powBits) || (value.powBits as number) < 0 || (value.powBits as number) > 32) throw new Error("invalid powBits");
  for (const key of ["sponsorAccountId", "operatorAccountId"] as const) if (!/^0\.0\.[1-9]\d*$/.test(value[key] as string)) throw new Error(`invalid ${key}`);
  for (const key of ["pitchMinTinybar", "pitchMaxTinybar"] as const) if (typeof value[key] !== "string" || !/^[1-9]\d*$/.test(value[key] as string)) throw new Error(`invalid ${key}`);
  if (BigInt(value.pitchMinTinybar as string) > BigInt(value.pitchMaxTinybar as string)) throw new Error("pitch minimum exceeds maximum");
  if (!/^\d+(\.\d{1,8})?$/.test(value.visitorInitialHbar as string)) throw new Error("invalid visitorInitialHbar");
  if (!Array.isArray(value.trustedProxies) || value.trustedProxies.some((cidr) => typeof cidr !== "string" || !/^[0-9a-f.:]+(\/\d{1,3})?$/i.test(cidr))) throw new Error("invalid trustedProxies");
  if (value.quotaExemptPath !== undefined && (typeof value.quotaExemptPath !== "string" || !isAbsolute(value.quotaExemptPath))) throw new Error("invalid quotaExemptPath");
  return value as unknown as WebConfig;
}

/**
 * Addresses whose account creations carry no per-IP quota: the trusted proxies plus an optional server-side file outside git
 * (`{"addresses": ["<ip or cidr>"]}`), so an operator's own address never lands in the public repository. A missing file is no
 * exemption; an unreadable or malformed one stops the start. Errors never echo the file's contents.
 */
export async function quotaExemptions(config: Pick<WebConfig, "trustedProxies" | "quotaExemptPath">): Promise<string[]> {
  if (config.quotaExemptPath === undefined) return [...config.trustedProxies];
  let raw: string;
  try { raw = await readFile(config.quotaExemptPath, "utf8"); } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [...config.trustedProxies];
    throw new Error("quota exemption file is unreadable");
  }
  let addresses: unknown;
  try { addresses = (JSON.parse(raw) as Record<string, unknown>).addresses; } catch { throw new Error("quota exemption file is not JSON"); }
  if (!Array.isArray(addresses) || addresses.some((cidr) => !validCidr(cidr))) throw new Error("quota exemption file is invalid");
  return [...config.trustedProxies, ...(addresses as string[])];
}

function validCidr(cidr: unknown): boolean {
  if (typeof cidr !== "string") return false;
  const [address, length, extra] = cidr.split("/");
  const ip = parseIp(address ?? "");
  if (ip === null || extra !== undefined) return false;
  return length === undefined || (/^\d{1,3}$/.test(length) && Number(length) <= ip.bits);
}

export type ProposerFacts = { limits: Omit<RoomLimitConfig, "maxPitchTinybar">; maxPegDeviationBps: number; tokens: Array<{ symbol: "USDC" | "SAUCE"; tokenId: string }> };

function tokenId(evm: unknown): string {
  if (typeof evm !== "string" || !/^0x0{24}[0-9a-f]{16}$/i.test(evm)) throw new Error("proposer token address is not a long-zero address");
  return `0.0.${BigInt(evm)}`;
}

/** What the public room shows about the proposer's limits, read once from the proposer's own committed config. */
export async function loadProposerFacts(path: string, root: string): Promise<ProposerFacts> {
  const file = JSON.parse(await readFile(isAbsolute(path) ? path : join(root, path), "utf8")) as Record<string, any>;
  const positive = (key: string): number => { if (!Number.isSafeInteger(file[key]) || file[key] < 1) throw new Error(`proposer config ${key} is invalid`); return file[key]; };
  const amount = (key: string): bigint => { if (typeof file[key] !== "string" || !/^[1-9]\d*$/.test(file[key])) throw new Error(`proposer config ${key} is invalid`); return BigInt(file[key]); };
  const peg = file.policy?.maxPegDeviationBps;
  if (!Number.isSafeInteger(peg) || peg < 1) throw new Error("proposer config maxPegDeviationBps is invalid");
  return {
    limits: { maxSchedulesPerHour: positive("maxSchedulesPerHour"), maxSchedulesPerDay: positive("maxSchedulesPerDay"), dailyCapTinybar: amount("dailyCapTinybar"), minPitchTinybar: amount("minPitchTinybar"), maxProposalsPerPayerPerDay: positive("maxProposalsPerPayerPerDay"), maxRequestAgeSec: positive("maxRequestAgeSec") },
    maxPegDeviationBps: peg,
    tokens: [{ symbol: "USDC", tokenId: tokenId(file.policy?.tokenEvmAddress?.USDC) }, { symbol: "SAUCE", tokenId: tokenId(file.policy?.tokenEvmAddress?.SAUCE) }],
  };
}

/** The request age the room states use; the web refuses to start when its own copy differs from the proposer's, whose queue it describes. */
export function requestAgeSec(config: Pick<WebConfig, "maxRequestAgeSec">, facts: ProposerFacts): number {
  if (config.maxRequestAgeSec !== facts.limits.maxRequestAgeSec) throw new Error(`maxRequestAgeSec differs: web ${config.maxRequestAgeSec} s, proposer ${facts.limits.maxRequestAgeSec} s`);
  return facts.limits.maxRequestAgeSec;
}
