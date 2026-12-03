// `pnpm typecheck` builds the workspace first; Node 24 then strips this script's types.
import { EnsNameService, MirrorClient, SaucerSwapDex, UniswapMarketDesk, toScheduledSwapBody } from "../../packages/infrastructure/dist/index.js";

const mirror = new MirrorClient("https://testnet.mirrornode.hedera.com");
const router = "0x0000000000000000000000000000000000004b40" as const;
const dex = new SaucerSwapDex("https://testnet.mirrornode.hedera.com", {
  routerEvmAddress: router,
  whbarTokenEvmAddress: "0x0000000000000000000000000000000000003ad2",
  tokenEvmAddress: {
    USDC: "0x0000000000000000000000000000000000001549",
    SAUCE: "0x000000000000000000000000000000000000120f46",
  },
});
const market = new UniswapMarketDesk("https://ethereum-rpc.publicnode.com", "https://eth.drpc.org");
const ens = new EnsNameService("https://ethereum-sepolia-rpc.publicnode.com");

const schedule = await mirror.getSchedule("0.0.11716779");
console.log("schedule", schedule === null ? null : toScheduledSwapBody(schedule));
console.log("quote", await dex.quoteHbarToToken(100_000_000n, "USDC"));
console.log("peg", await market.readPeg());
console.log("stress", await market.readStress());

try {
  console.log("committee", await ens.readCommittee("threekeys.eth"));
} catch (error) {
  console.log("committee error", error instanceof Error ? error.message : String(error));
  const client = (ens as unknown as { client: { getEnsText(args: { name: string; key: string }): Promise<string | null> } }).client;
  for (const label of ["claude", "gpt", "gemini"]) {
    const name = `${label}.threekeys.eth`;
    try {
      console.log(name, await client.getEnsText({ name, key: "hedera-pubkey" }));
    } catch (memberError) {
      console.log(`${name} error`, memberError instanceof Error ? memberError.message : String(memberError));
    }
  }
}
