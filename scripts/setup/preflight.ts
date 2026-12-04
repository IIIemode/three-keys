import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadDeploy, viem, viemChains } from "./lib.ts";

export type PreflightBalances = { operatorTinybar: bigint; treasuryTinybar: bigint; feeTinybar: Record<string, bigint>; sepoliaWei: Record<string, bigint> };
export type PreflightRow = { name: string; actual: bigint; required: bigint; unit: "HBAR" | "ETH"; ok: boolean };

export function preflightRows(balances: PreflightBalances, agents: readonly string[]): PreflightRow[] {
  const rows: PreflightRow[] = [
    { name: "operator", actual: balances.operatorTinybar, required: 2_000_000_000n, unit: "HBAR", ok: balances.operatorTinybar >= 2_000_000_000n },
    { name: "treasury", actual: balances.treasuryTinybar, required: 1_000_000_000n, unit: "HBAR", ok: balances.treasuryTinybar >= 1_000_000_000n },
  ];
  for (const label of agents) {
    const fee = balances.feeTinybar[label] ?? 0n; const sepolia = balances.sepoliaWei[label] ?? 0n;
    rows.push({ name: `${label} fee`, actual: fee, required: 100_000_000n, unit: "HBAR", ok: fee >= 100_000_000n });
    rows.push({ name: `${label} Sepolia`, actual: sepolia, required: 1_000_000_000_000_000n, unit: "ETH", ok: sepolia >= 1_000_000_000_000_000n });
  }
  return rows;
}

export function preflightExitCode(balances: PreflightBalances, agents: readonly string[]): number {
  return preflightRows(balances, agents).every((row) => row.ok) ? 0 : 1;
}

async function hbar(account: string): Promise<bigint> {
  const response = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/balances?account.id=${encodeURIComponent(account)}`);
  const body = await response.json() as { balances?: { balance?: number }[] };
  return BigInt(body.balances?.[0]?.balance ?? 0);
}
async function main(): Promise<void> {
  const deploy = loadDeploy();
  if (deploy === null) throw new Error("deploy/testnet.json missing");
  const eth = viem.createPublicClient({ chain: viemChains.sepolia, transport: viem.http(process.env.ETH_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com") });
  const agents = ["claude", "gpt", "gemini"];
  const balances: PreflightBalances = { operatorTinybar: await hbar(deploy.operator), treasuryTinybar: await hbar(deploy.treasury), feeTinybar: {}, sepoliaWei: {} };
  for (const label of agents) { balances.feeTinybar[label] = await hbar(deploy.agents[label].feeAccount); balances.sepoliaWei[label] = await eth.getBalance({ address: deploy.ens.agents[label].sepoliaAddress }); }
  const rows = preflightRows(balances, agents).map((row) => ({ name: row.name, actual: `${Number(row.actual) / (row.unit === "HBAR" ? 1e8 : 1e18)} ${row.unit}`, required: `${Number(row.required) / (row.unit === "HBAR" ? 1e8 : 1e18)} ${row.unit}`, ok: row.ok }));
  console.table(rows); process.exitCode = preflightExitCode(balances, agents);
}
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) void main().catch((error) => { console.error(error instanceof Error ? error.message : "preflight failed"); process.exitCode = 1; });
