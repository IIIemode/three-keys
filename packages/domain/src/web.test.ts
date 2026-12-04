import { describe, expect, it } from "vitest";
import { clientAddress, inWindow, ipInCidr, ipLimitKey, isTerminalState, leadingZeroBits, likelySkipReason, requestState, roomLimits, validPow } from "./web.js";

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
  const config = { maxSchedulesPerHour: 2, maxSchedulesPerDay: 5, maxProposalsPerPayerPerDay: 3, dailyCapTinybar: 500n, minPitchTinybar: 100n, maxPitchTinybar: 200n, maxRequestAgeSec: 300 };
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
  it("spends the cap as the proposer does: mirror treasury debits (swap plus fees) plus held schedules, an executed swap past its hold counted once", () => {
    const items = [{ atMs: now - 7_200_000, amountTinybar: 100n, committed: true, expirationSec: (now - 7_200_000) / 1000 + 540, executedAtSec: (now - 7_000_000) / 1000 }, { atMs: now - 1000, amountTinybar: 100n, committed: true }];
    expect(roomLimits(items, now, config, [{ atSec: (now - 7_000_000) / 1000, tinybar: 180n }]).treasurySpentTodayTinybar).toBe("280");
  });
  it("keeps an executed swap counted past its hold while the debit list lags behind its execution second", () => {
    // proposed 800 s ago, hold ended 200 s ago (expiry + 60 s), executed 500 s ago
    const executed = [{ atMs: now - 800_000, amountTinybar: 100n, committed: true, expirationSec: (now - 200_000) / 1000 - 60, executedAtSec: (now - 500_000) / 1000 }];
    const before = [{ atSec: (now - 3_600_000) / 1000, tinybar: 50n }];
    expect(roomLimits(executed, now, config, before).treasurySpentTodayTinybar).toBe("150");
    expect(roomLimits(executed, now, config, [...before, { atSec: (now - 500_000) / 1000, tinybar: 120n }]).treasurySpentTodayTinybar).toBe("170");
  });
  it("times the next slot by when treasury debits leave the 24 h window, not by schedule times", () => {
    const debits = [{ atSec: (now - 9_000_000) / 1000, tinybar: 150n }, { atSec: (now - 5_000_000) / 1000, tinybar: 300n }];
    // spent 450 of 500, min pitch 100: the 150 debit leaving frees enough
    expect(roomLimits([{ atMs: now - 9_500_000, amountTinybar: 100n, committed: true, expirationSec: (now - 9_500_000) / 1000 + 540, executedAtSec: (now - 9_000_000) / 1000 }], now, config, debits).nextSlotAtMs).toBe(now - 9_000_000 + 86_400_000 + 1000); // the window keeps the debit through its last second
    expect(roomLimits([], now, config, [{ atSec: (now - 90_000_000) / 1000, tinybar: 450n }]).treasurySpentTodayTinybar).toBe("0");
  });
  it("counts a held schedule until its expiry + 60 s second and drops it after", () => {
    const held = [{ atMs: now - 300_000, amountTinybar: 200n, committed: true, expirationSec: now / 1000 + 240 }];
    expect(roomLimits(held, now + 300_999, config, []).treasurySpentTodayTinybar).toBe("200");
    expect(roomLimits(held, now + 301_000, config, []).treasurySpentTodayTinybar).toBe("0");
  });
  it("names the second after the hold's last one, expiry + 60 s, as the next slot when it frees enough, before any debit leaves the window", () => {
    // spent 250 (debit, leaves the window in ~23.7 h) + 200 held = 450 of 500, min pitch 100: the hold ending in 200 s frees enough
    const held = [{ atMs: now - 300_000, amountTinybar: 200n, committed: true, expirationSec: now / 1000 + 140 }];
    const limits = roomLimits(held, now, config, [{ atSec: (now - 1_000_000) / 1000, tinybar: 250n }]);
    expect(limits).toMatchObject({ treasurySpentTodayTinybar: "450", nextSlotAtMs: now + 201_000 });
  });
  it("names a slot at the first moment its own spend figure lets a minimum pitch in, never a moment earlier", () => {
    const held = [{ atMs: now - 300_000, amountTinybar: 200n, committed: true, expirationSec: now / 1000 + 140 }];
    const debits = [{ atSec: (now - 86_000_000) / 1000, tinybar: 200n }, { atSec: (now - 1_000_000) / 1000, tinybar: 250n }];
    for (const [items, list] of [[held, [debits[1]!]], [[], debits], [held, debits]] as const) {
      const slot = roomLimits(items, now, config, list).nextSlotAtMs;
      expect(slot).not.toBeNull(); if (slot === null) continue;
      const spentAt = (ms: number) => BigInt(roomLimits(items, ms, config, list).treasurySpentTodayTinybar);
      expect(spentAt(slot - 1) + config.minPitchTinybar).toBeGreaterThan(config.dailyCapTinybar);
      expect(spentAt(slot) + config.minPitchTinybar).toBeLessThanOrEqual(config.dailyCapTinybar);
    }
  });
  it("names now + 24 h when open schedules keep the spend over the cap after every debit leaves: an executing schedule frees no earlier", () => {
    // spent 50 (debit, leaves in 1 h) + 420 open of 500, min pitch 100: with the debit gone 420 + 100 is still over the cap
    const open = [{ atMs: now - 60_000, amountTinybar: 420n, committed: true }];
    const limits = roomLimits(open, now, config, [{ atSec: (now - 82_800_000) / 1000, tinybar: 50n }]);
    expect(limits).toMatchObject({ treasurySpentTodayTinybar: "470", nextSlotAtMs: now + 86_400_000 });
    expect(roomLimits(open, now, config, []).nextSlotAtMs).toBe(now + 86_400_000);
  });
  it("ignores schedules older than a day", () => {
    expect(roomLimits([{ atMs: now - 90_000_000, amountTinybar: 400n, committed: true }], now, config, [])).toMatchObject({ schedulesToday: 0, treasurySpentTodayTinybar: "0", nextSlotAtMs: null });
  });
});

describe("likely skip reason", () => {
  const config = { maxSchedulesPerHour: 2, maxSchedulesPerDay: 6, maxProposalsPerPayerPerDay: 3, dailyCapTinybar: 500n, minPitchTinybar: 100n, maxPitchTinybar: 200n, maxRequestAgeSec: 300 };
  const AT = 10 * 86_400_000; const HOUR = 3_600_000; const DAY = 86_400_000;
  const request = { seq: 50, payer: "0.0.7", amountTinybar: 100n, atMs: AT };
  const made = (requestSeq: number, createdAtMs: number, payer = "0.0.7") => ({ requestSeq, payer, createdAtMs });
  const three = [made(10, AT - 20 * HOUR), made(11, AT - 15 * HOUR), made(12, AT - 10 * HOUR)];
  it("names the payer budget when the payer has used up its proposals in the last 24 h", () => {
    expect(likelySkipReason(request, three, config)).toBe("payer budget");
  });
  it("counts a proposal exactly 24 h old as inside the window and one a millisecond older as outside, like the proposer's >= since", () => {
    expect(likelySkipReason(request, [made(10, AT - DAY), made(11, AT - 15 * HOUR), made(12, AT - 10 * HOUR)], config)).toBe("payer budget");
    expect(likelySkipReason(request, [made(10, AT - DAY - 1), made(11, AT - 15 * HOUR), made(12, AT - 10 * HOUR)], config)).toBe("other");
  });
  it("does not charge the payer for other payers' proposals", () => {
    expect(likelySkipReason(request, three.map((item) => ({ ...item, payer: "0.0.8" })), config)).toBe("other");
  });
  it("counts a proposal made after the request's own time when it belongs to an earlier request, and ignores one of a later request", () => {
    const late = [made(10, AT - 5 * HOUR), made(11, AT - 4 * HOUR), made(12, AT + 60_000)];
    expect(likelySkipReason(request, late, config)).toBe("payer budget");
    expect(likelySkipReason(request, late.map((item) => ({ ...item, requestSeq: item.requestSeq + 100 })), config)).toBe("other");
  });
  it("names the schedule budget for the daily count, ahead of the payer budget", () => {
    const day = [1, 2, 3, 4, 5, 6].map((n) => made(n, AT - n * 3 * HOUR, `0.0.${n + 100}`));
    expect(likelySkipReason(request, day, config)).toBe("schedule budget");
    expect(likelySkipReason(request, [...day, ...three], config)).toBe("schedule budget");
  });
  it("names the schedule budget for a full hour, which the proposer waits on and then drops as stale", () => {
    expect(likelySkipReason(request, [made(1, AT - HOUR, "0.0.1"), made(2, AT - 60_000, "0.0.2")], config)).toBe("schedule budget");
    expect(likelySkipReason(request, [made(1, AT - HOUR - 1, "0.0.1"), made(2, AT - 60_000, "0.0.2")], config)).toBe("other");
  });
  it("names an amount below the minimum or above the per-pitch cap before any budget", () => {
    expect(likelySkipReason({ ...request, amountTinybar: 99n }, three, config)).toBe("below minimum");
    expect(likelySkipReason({ ...request, amountTinybar: 201n }, three, config)).toBe("per-pitch cap");
    expect(likelySkipReason({ ...request, amountTinybar: 200n }, [], config)).toBe("other");
  });
  it("falls back to other when no check the web can recompute fires", () => {
    expect(likelySkipReason(request, [], config)).toBe("other");
  });
});
