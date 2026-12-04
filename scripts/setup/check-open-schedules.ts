import { readFile } from "node:fs/promises";
import { MirrorClient } from "../../packages/infrastructure/src/index.js";

const deploy = JSON.parse(await readFile(new URL("../../deploy/testnet.json", import.meta.url), "utf8")) as { treasury: string; operator: string };
const mirror = new MirrorClient("https://testnet.mirrornode.hedera.com");
const open = await mirror.listOpenTreasurySchedules(deploy.treasury, deploy.operator, BigInt(Math.floor(Date.now() / 1_000)));
if (open.length > 0) {
  console.error(`open treasury schedules: ${open.join(", ")}`);
  process.exitCode = 1;
} else console.log("no open treasury schedules");
