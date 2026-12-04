import { MirrorError } from "@three-keys/infrastructure";
import { describe, expect, it, vi } from "vitest";
import { cycleFailure, every, roomScheduleFailure } from "./main.js";

describe("cycleFailure", () => {
  it("logs the status of a mirror failure, so a failed room cycle names the answer it could not use", () => {
    expect(cycleFailure("room", new MirrorError("mirror 502: body is not JSON"))).toBe("[web] room cycle failed: MirrorError: mirror 502: body is not JSON");
    expect(cycleFailure("room", new MirrorError(`mirror 500: ${"x".repeat(500)}`))).toHaveLength("[web] room cycle failed: MirrorError: ".length + 200);
  });

  it("logs only the name of any other error, since its message may carry an RPC URL with a key", () => {
    expect(cycleFailure("committee", new TypeError("fetch failed: https://rpc.example/v2/secret-key"))).toBe("[web] committee cycle failed: TypeError");
    expect(cycleFailure("market", "boom")).toBe("[web] market cycle failed: unknown");
  });

  it("is what a failed background cycle writes to the log", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      every("room", 3_600_000, async () => { throw new MirrorError("mirror 503: body is not JSON"); });
      await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("[web] room cycle failed: MirrorError: mirror 503: body is not JSON"));
    } finally { logged.mockRestore(); }
  });
});

describe("roomScheduleFailure", () => {
  it("names the schedule and the mirror status of a failed refresh", () => {
    expect(roomScheduleFailure("0.0.900", new MirrorError("mirror 503: body is not JSON"))).toBe("[web] room schedule 0.0.900 refresh cycle failed: MirrorError: mirror 503: body is not JSON");
  });

  it("prints only the name of any other error, never its message", () => {
    const line = roomScheduleFailure("0.0.900", new Error("fetch failed: https://rpc.example/v2/secret-key"));
    expect(line).toBe("[web] room schedule 0.0.900 refresh cycle failed: Error");
    expect(line).not.toContain("secret-key");
  });
});
