import { describe, expect, it } from "vitest";
import { bodyHash, type ScheduledSwapBody } from "./scheduledBody.js";

const body: ScheduledSwapBody = {
  scheduleId: "0.0.123", payerAccountId: "0.0.999", contractEvmAddress: "0x2222222222222222222222222222222222222222",
  functionSelector: "0x7ff36ab5", path: ["0x3333333333333333333333333333333333333333", "0x4444444444444444444444444444444444444444"],
  recipientEvmAddress: "0x1111111111111111111111111111111111111111", payableTinybar: 100n, maxTransactionFeeTinybar: 100_000_000n, amountOutMin: 980n,
  deadlineSec: 1001n, gas: 1_000_000n, scheduleMemo: "pitch-1234", expirationSec: 1050n, waitForExpiry: false, strictDecode: true,
};

describe("bodyHash", () => {
  it("pins the fixed body hash", () => {
    expect(bodyHash(body)).toBe("fe614bcf2c37cd5068e81b9cd06dea3802a23f46e9d206e921101efd01528435");
  });

  it.each(Object.keys(body) as (keyof ScheduledSwapBody)[])("changes when %s changes", (field) => {
    const changed = structuredClone(body);
    const value = changed[field];
    if (typeof value === "string") changed[field] = `${value}x` as never;
    else if (typeof value === "bigint") changed[field] = (value + 1n) as never;
    else if (typeof value === "boolean") changed[field] = !value as never;
    else changed[field] = [...value, "0x6666666666666666666666666666666666666666"] as never;
    expect(bodyHash(changed)).not.toBe(bodyHash(body));
  });
});
