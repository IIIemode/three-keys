import { describe, expect, it } from "vitest";
import { proposalEnvelopeJson } from "@three-keys/domain";
import { proposalFromMessage } from "./deliberateInput.js";

describe("proposal envelope", () => {
  it("round-trips the canonical proposer envelope through the worker parser", () => {
    const json = proposalEnvelopeJson({ v: 1, pitchId: "pitch-1234", scheduleId: "0.0.7", bodyHash: "a".repeat(64), requestSeq: 4 });
    expect(proposalFromMessage(Buffer.from(json).toString("base64"))).toEqual({ v: 1, pitchId: "pitch-1234", scheduleId: "0.0.7", bodyHash: "a".repeat(64), requestSeq: 4 });
  });
});
