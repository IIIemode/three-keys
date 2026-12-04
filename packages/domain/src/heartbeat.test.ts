import { describe, expect, it } from "vitest";
import { parseHeartbeatEnvelope } from "./heartbeat.js";
import { parseVerdictEnvelope } from "./verdictEnvelope.js";

describe("heartbeat envelope", () => {
  const heartbeat = { payload: { kind: "heartbeat", agent: "claude", atMs: 1 }, sig: "a".repeat(128) };
  const verdict = { payload: { v: 1, agent: "claude", pitchId: "pitch", scheduleId: "0.0.1", bodyHash: "a".repeat(64), vote: "no", reasons: ["PEG"], atMs: 1 }, sig: "a".repeat(128) };

  it("keeps heartbeat and verdict signing domains separate", () => {
    expect(parseHeartbeatEnvelope(heartbeat)).toEqual(heartbeat);
    expect(parseVerdictEnvelope(heartbeat)).toBeNull();
    expect(parseVerdictEnvelope(verdict)).toEqual(verdict);
    expect(parseHeartbeatEnvelope(verdict)).toBeNull();
  });

  it.each([
    { payload: { ...heartbeat.payload, extra: true }, sig: heartbeat.sig },
    { payload: { ...heartbeat.payload, kind: "verdict" }, sig: heartbeat.sig },
  ])("rejects an envelope outside the exact heartbeat schema", (value) => {
    expect(parseHeartbeatEnvelope(value)).toBeNull();
  });
});
