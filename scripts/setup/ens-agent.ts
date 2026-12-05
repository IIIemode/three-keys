// Agent-side Sepolia actions of the setup. Called by ens.sh; never takes a key on the command line.
//
//   node scripts/setup/ens-agent.ts keygen                 create agent-{a,b,c}-sepolia.key if missing, print the addresses
//   node scripts/setup/ens-agent.ts text <name> <key>      read an ENS text record through the Universal Resolver
//   node scripts/setup/ens-agent.ts addr <name>            read the name's ETH address, addr(60), through the Universal Resolver
//   node scripts/setup/ens-agent.ts role <prompt.md>       the agent's committee role, by the same rule the pitch room uses
//   node scripts/setup/ens-agent.ts write-verdict <label> <value>   the agent writes `last-verdict` with its own key
//
// Keys live in ~/.config/three-keys/keys/agent-{a,b,c}-sepolia.key (mode 600), outside the repo.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { committeeRole } from "../../apps/web/src/client/logic.ts";
import { keyFileIsSafe } from "../../packages/infrastructure/src/store/keyFile.ts";
import { loadDeploy, sleep, viem, viemAccounts, viemChains, viemEns } from "./lib.ts";

const { createPublicClient, createWalletClient, http, parseAbi } = viem;
const { generatePrivateKey, privateKeyToAccount } = viemAccounts;
const { packetToBytes, normalize } = viemEns;
const bytesToHex = viem.bytesToHex;

const KEY_DIR = join(homedir(), ".config", "three-keys", "keys");
const SLOTS: Record<string, string> = { claude: "a", gpt: "b", gemini: "c" };
const RPC = process.env.ETH_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const abi = parseAbi(["function setText(bytes name, string key, string value)"]);

const keyFile = (label: string): string => join(KEY_DIR, `agent-${SLOTS[label]}-sepolia.key`);

async function loadKey(label: string): Promise<`0x${string}`> {
  if (SLOTS[label] === undefined) throw new Error(`unknown agent label ${label}`);
  // Same rule as the agent's own start: a regular file of this user, no group or other bits.
  if (!(await keyFileIsSafe(keyFile(label)))) throw new Error(`key file for ${label} must be a regular file owned by this user with mode 600`);
  const text = readFileSync(keyFile(label), "utf8").trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(text)) throw new Error(`key file for ${label} is malformed`);
  return `0x${text}`;
}

async function keygen(): Promise<void> {
  if (!existsSync(KEY_DIR)) mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  const addresses: Record<string, string> = {};
  for (const label of Object.keys(SLOTS)) {
    const file = keyFile(label);
    if (!existsSync(file)) {
      writeFileSync(file, `${generatePrivateKey()}\n`, { mode: 0o600, flag: "wx" });
      chmodSync(file, 0o600);
    }
    addresses[label] = privateKeyToAccount(await loadKey(label)).address;
  }
  console.log(JSON.stringify(addresses));
}

const publicClient = () => createPublicClient({ chain: viemChains.sepolia, transport: http(RPC) });

async function text(name: string, key: string): Promise<void> {
  const value = await publicClient().getEnsText({ name: normalize(name), key });
  process.stdout.write(value ?? "");
}

async function addr(name: string): Promise<void> {
  const value = await publicClient().getEnsAddress({ name: normalize(name), coinType: 60n });
  process.stdout.write(value ?? "");
}

// The ENS profile names the same role the pitch room shows, so a renamed persona cannot leave a stale alias.
function role(promptFile: string): void {
  const value = committeeRole(readFileSync(promptFile, "utf8"));
  if (value === null) throw new Error(`no committee role in ${promptFile}`);
  process.stdout.write(value.toLowerCase());
}

async function writeVerdict(label: string, value: string): Promise<void> {
  const deploy = loadDeploy();
  const resolver = deploy?.ens?.agents?.[label]?.resolver as `0x${string}` | undefined;
  const parent: string = deploy?.ens?.parentName ?? "threekeys.eth";
  if (resolver === undefined) throw new Error(`no resolver recorded for ${label}`);
  const account = privateKeyToAccount(await loadKey(label));
  const wallet = createWalletClient({ account, chain: viemChains.sepolia, transport: http(RPC) });
  const client = publicClient();
  const name = bytesToHex(packetToBytes(`${label}.${parent}`));
  let hash: `0x${string}` | undefined;
  for (let attempt = 1; attempt <= 6 && hash === undefined; attempt++) {
    try {
      hash = await wallet.writeContract({ address: resolver, abi, functionName: "setText", args: [name, "last-verdict", value] });
    } catch (error) {
      // Public RPC lag: "nonce too low" right after a previous send; wait and retry. Anything else is real.
      if (!/nonce too low|already known|replacement transaction underpriced/i.test(String(error)) || attempt === 6) throw error;
      await sleep(8_000);
    }
  }
  const receipt = await client.waitForTransactionReceipt({ hash: hash!, timeout: 180_000 });
  if (receipt.status !== "success") throw new Error(`${label} last-verdict write reverted (${hash})`);
  console.log(JSON.stringify({ label, agentAddress: account.address, txHash: hash, status: receipt.status, gasUsed: receipt.gasUsed.toString() }));
}

const [command, ...args] = process.argv.slice(2);
if (command === "keygen") await keygen();
else if (command === "text" && args.length === 2) await text(args[0]!, args[1]!);
else if (command === "addr" && args.length === 1) await addr(args[0]!);
else if (command === "role" && args.length === 1) role(args[0]!);
else if (command === "write-verdict" && args.length === 2) await writeVerdict(args[0]!, args[1]!);
else {
  console.error("usage: ens-agent.ts keygen | text <name> <key> | addr <name> | role <prompt.md> | write-verdict <label> <value>");
  process.exitCode = 2;
}
