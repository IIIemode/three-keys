import { loadDeploy, viem, viemChains } from "./lib.ts";

const deploy = loadDeploy();
if (deploy === null) throw new Error("deploy/testnet.json missing");
const client = viem.createPublicClient({ chain: viemChains.sepolia, transport: viem.http(process.env.ETH_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com") });
for (const label of ["claude", "gpt", "gemini"]) {
  const expected = deploy.ens.agents[label].resolver.toLowerCase();
  const actual = await client.getEnsResolver({ name: `${label}.${deploy.ens.parentName}` });
  if (actual === null || actual.toLowerCase() !== expected) throw new Error(`${label} ENS resolver differs from deploy/testnet.json`);
  console.log(`${label} resolver ok`);
}
