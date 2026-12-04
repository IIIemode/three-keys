import { describe, expect, it } from "vitest";
import { preflightExitCode } from "./preflight.js";

const good = () => ({ operatorTinybar: 2_000_000_000n, treasuryTinybar: 1_000_000_000n, feeTinybar: { claude: 100_000_000n }, sepoliaWei: { claude: 1_000_000_000_000_000n } });

describe("preflight thresholds", () => {
  it.each([
    ["operator", (value: ReturnType<typeof good>) => { value.operatorTinybar -= 1n; }],
    ["treasury", (value: ReturnType<typeof good>) => { value.treasuryTinybar -= 1n; }],
    ["fee account", (value: ReturnType<typeof good>) => { value.feeTinybar.claude -= 1n; }],
    ["Sepolia", (value: ReturnType<typeof good>) => { value.sepoliaWei.claude -= 1n; }],
  ])("returns non-zero for a %s shortfall", (_name, reduce) => {
    const balances = good(); reduce(balances);
    expect(preflightExitCode(balances, ["claude"])).toBe(1);
  });
  it("returns zero when all thresholds are met", () => expect(preflightExitCode(good(), ["claude"])).toBe(0));
});
