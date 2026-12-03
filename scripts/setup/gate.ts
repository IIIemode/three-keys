// Step 6 of the ENS setup: call the app's own exported startup() once per agent against the live world and
// require ok. The gate is not re-implemented here; this only builds its inputs from deploy/testnet.json.
// A label-to-key mix-up (claude's label with gpt's key) fails here even though a set comparison would pass.
//
//   node --experimental-transform-types --import ./scripts/setup/ts-resolve.mjs scripts/setup/gate.ts
import { readFileSync } from "node:fs";
import { startup } from "../../apps/agent/src/main.ts";
import { EnsNameService, MirrorClient } from "../../packages/infrastructure/src/index.ts";
import { config as fixturePolicy } from "../../packages/domain/src/policyFixture.ts";
import { MIRROR, S1_STATE_FILE, loadDeploy, sleep } from "./lib.ts";

const deploy = loadDeploy();
if (deploy === null) throw new Error("deploy/testnet.json missing");
const keysBySlot: Record<string, string> = JSON.parse(readFileSync(S1_STATE_FILE, "utf8")).agentPublicKeys;
const slot: Record<string, string> = { claude: "A", gpt: "B", gemini: "C" };

// Real treasury/router/token addresses from spikes/s2/NOTES.md (long-zero EVM forms of the Hedera ids).
const policy = {
  ...fixturePolicy,
  treasuryAccountId: deploy.treasury as string,
  treasuryEvmAddress: "0x0000000000000000000000000000000000b2c854",
  routerEvmAddress: "0x0000000000000000000000000000000000004b40",
  whbarEvmAddress: "0x0000000000000000000000000000000000003ad2",
  tokenEvmAddress: { USDC: "0x0000000000000000000000000000000000001549", SAUCE: "0x0000000000000000000000000000000000120f46" },
  perPitchCapTinybar: 500_000_000n,
  dailyCapTinybar: 2_000_000_000n,
  maxGas: 300_000n,
};

const names = new EnsNameService(process.env.ETH_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com");
const mirror = new MirrorClient(MIRROR);
let failed = false;

for (const label of ["claude", "gpt", "gemini"]) {
  const agentPublicKey = keysBySlot[slot[label]!]!;
  let result: Awaited<ReturnType<typeof startup>> | undefined;
  let lastLog = "";
  // The public RPC lags a few seconds behind a write: retry the whole gate a few times before calling it a failure.
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      result = await startup(
        { agent: label, policy, parentEnsName: deploy.ens.parentName, treasuryId: deploy.treasury, topics: deploy.topics, proposerPublicKey: deploy.operatorPublicKey },
        { names, mirror, agentPublicKey, log: (message: string) => { lastLog = message; } },
      );
    } catch (error) {
      result = undefined;
      lastLog = error instanceof Error ? error.message : String(error);
    }
    if (result?.ok) break;
    await sleep(10_000);
  }
  if (result?.ok) {
    console.log(`  startup(${label}) ok - "${lastLog}", persona ${result.persona.length} chars`);
  } else {
    failed = true;
    console.error(`  startup(${label}) FAILED: ${result ? `${result.reason} (${lastLog})` : lastLog}`);
  }
}
if (failed) process.exit(1);
console.log("  startup gate: ok x3");
