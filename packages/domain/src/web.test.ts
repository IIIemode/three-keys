import { describe, expect, it } from "vitest";
import { clientAddress, inWindow, ipInCidr, ipLimitKey, isTerminalState, leadingZeroBits, requestState, roomLimits, validPow } from "./web.js";

describe("client address", () => {
  const trusted = ["172.20.0.0/16"];
  it("uses the rightmost forwarded hop that is not a trusted proxy", () => {
    expect(clientAddress("172.20.0.1", "6.6.6.6, 203.0.113.9, 172.20.0.5", trusted)).toBe("203.0.113.9");
  });
  it("ignores forwarded headers from a peer that is not a trusted proxy", () => {
    expect(clientAddress("198.51.100.4", "203.0.113.9", trusted)).toBe("198.51.100.4");
  });
  it("falls back to the proxy when the forwarded chain is unparsable", () => {
    expect(clientAddress("172.20.0.1", "not-an-ip", trusted)).toBe("172.20.0.1");
  });
  it("matches IPv4-mapped peers and IPv6 CIDRs", () => {
    expect(ipInCidr("::ffff:172.20.3.4", "172.20.0.0/16")).toBe(true);
    expect(ipInCidr("2001:db8::1", "2001:db8::/32")).toBe(true);
    expect(ipInCidr("2001:db9::1", "2001:db8::/32")).toBe(false);
  });
});

describe("faucet quota key", () => {
  it("charges IPv4 by address", () => { expect(ipLimitKey("203.0.113.9")).toBe("203.0.113.9"); });
  it("charges IPv6 by its /64 even when the address is written compressed", () => {
    expect(ipLimitKey("2001:db8:1:2::9")).toBe("2001:0db8:0001:0002::/64");
    expect(ipLimitKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:0db8:0001:0002::/64");
  });
  it("gives loopback, private and exempt proxy addresses no per-IP quota", () => {
    expect(ipLimitKey("127.0.0.1")).toBeNull();
    expect(ipLimitKey("172.20.0.1")).toBeNull();
    expect(ipLimitKey("::1")).toBeNull();
    expect(ipLimitKey("203.0.113.9", ["203.0.113.0/24"])).toBeNull();
    expect(ipLimitKey(null)).toBeNull();
  });
});

describe("windows and proof of work", () => {
  it("keeps only entries inside the window", () => { expect(inWindow([1, 50, 99, 100, 101], 60, 100)).toEqual([50, 99, 100]); });
  it("counts leading zero bits across bytes", () => { expect(leadingZeroBits(Uint8Array.of(0, 0b0010_0000))).toBe(10); });
  it("rejects an absurd bit count and an oversized nonce", () => {
    expect(validPow("s", "02", "1", 300)).toBe(false);
    expect(validPow("s", "02", "1".repeat(129), 0)).toBe(false);
  });
});

describe("request state", () => {
  it("is waiting until the request is older than the proposer window plus a minute", () => {
    expect(requestState(1000, false, 1_000_000 + 360_000, 300)).toBe("waiting");
    expect(requestState(1000, false, 1_000_000 + 361_000, 300)).toBe("notProposed");
    expect(requestState(1000, true, 9_999_999_999, 300)).toBe("deliberating");
  });
  it("treats settling and deliberating as open", () => {
    expect(isTerminalState("settling")).toBe(false);
    expect(isTerminalState("rejecting")).toBe(false);
    expect(isTerminalState("executed")).toBe(true);
    expect(isTerminalState("notProposed")).toBe(true);
  });
});

describe("room limits", () => {
  const config = { maxSchedulesPerHour: 2, maxSchedulesPerDay: 5, dailyCapTinybar: 500n, minPitchTinybar: 100n };
  const now = 10 * 86_400_000;
  it("reports no wait while every limit has room", () => {
    const limits = roomLimits([{ atMs: now - 1000, amountTinybar: 100n, committed: true }], now, config, []);
    expect(limits).toMatchObject({ schedulesLastHour: 1, schedulesToday: 1, treasurySpentTodayTinybar: "100", nextSlotAtMs: null });
  });
  it("names the moment the oldest hourly slot frees up", () => {
    const limits = roomLimits([{ atMs: now - 3_000_000, amountTinybar: 1n, committed: false }, { atMs: now - 1000, amountTinybar: 1n, committed: false }], now, config, []);
    expect(limits.nextSlotAtMs).toBe(now - 3_000_000 + 3_600_000);
  });
  it("waits for the daily schedule count when it is exhausted", () => {
    const items = [1, 2, 3, 4, 5].map((n) => ({ atMs: now - n * 4_000_000, amountTinybar: 1n, committed: false }));
    expect(roomLimits(items, now, config, []).nextSlotAtMs).toBe(now - 5 * 4_000_000 + 86_400_000);
  });
  it("spends the cap as the policy does: mirror treasury debits (swap plus fees) plus open schedules, an executed swap counted once", () => {
    const items = [{ atMs: now - 7_200_000, amountTinybar: 100n, committed: true, executedAtSec: (now - 7_000_000) / 1000 }, { atMs: now - 1000, amountTinybar: 100n, committed: true }];
    expect(roomLimits(items, now, config, [{ atSec: (now - 7_000_000) / 1000, tinybar: 180n }]).treasurySpentTodayTinybar).toBe("280");
  });
  it("keeps an executed swap in the open sum while the debit list lags behind its execution second", () => {
    const executed = [{ atMs: now - 60_000, amountTinybar: 100n, committed: true, executedAtSec: (now - 30_000) / 1000 }];
    const before = [{ atSec: (now - 3_600_000) / 1000, tinybar: 50n }];
    expect(roomLimits(executed, now, config, before).treasurySpentTodayTinybar).toBe("150");
    expect(roomLimits(executed, now, config, [...before, { atSec: (now - 30_000) / 1000, tinybar: 120n }]).treasurySpentTodayTinybar).toBe("170");
  });
  it("times the next slot by when treasury debits leave the 24 h window, not by schedule times", () => {
    const debits = [{ atSec: (now - 9_000_000) / 1000, tinybar: 150n }, { atSec: (now - 5_000_000) / 1000, tinybar: 300n }];
    // spent 450 of 500, min pitch 100: the 150 debit leaving frees enough
    expect(roomLimits([{ atMs: now - 9_500_000, amountTinybar: 100n, committed: true, executedAtSec: (now - 9_000_000) / 1000 }], now, config, debits).nextSlotAtMs).toBe(now - 9_000_000 + 86_400_000);
    expect(roomLimits([], now, config, [{ atSec: (now - 90_000_000) / 1000, tinybar: 450n }]).treasurySpentTodayTinybar).toBe("0");
  });
  it("ignores schedules older than a day", () => {
    expect(roomLimits([{ atMs: now - 90_000_000, amountTinybar: 400n, committed: true }], now, config, [])).toMatchObject({ schedulesToday: 0, treasurySpentTodayTinybar: "0", nextSlotAtMs: null });
  });
});
