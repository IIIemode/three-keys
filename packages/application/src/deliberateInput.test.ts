import { describe, expect, it } from "vitest";
import { buildDeliberateInput } from "./deliberateInput.js";

const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");
const envelope = { sequenceNumber: 1, consensusTimestamp: "1.1", payerAccountId: "0.0.8", messageBase64: encoded({ v: 1, pitchId: "pitch-0001", scheduleId: "0.0.123", bodyHash: "a".repeat(64), requestSeq: 7 }), chunkTotal: 1 };
const request = (pitchId = "pitch-0001", chunkTotal = 1) => ({ sequenceNumber: 7, consensusTimestamp: "1.2", payerAccountId: "0.0.777", messageBase64: encoded({ pitchId, action: { kind: "swap", to: "USDC", amountTinybar: "1" }, thesis: "evidence" }), chunkTotal });

describe("buildDeliberateInput", () => {
  it("uses the requests-topic payer as the visitor identity", async () => {
    let topicId = "";
    const result = await buildDeliberateInput(envelope, { topicMessage: async (topic) => { topicId = topic; return request(); } }, "0.0.1");
    expect(result).toMatchObject({ input: { scheduleId: "0.0.123", visitorAccountId: "0.0.777", pitch: { pitchId: "pitch-0001" } } });
    expect(topicId).toBe("0.0.1");
  });

  it.each([
    ["missing", async () => null],
    ["chunked", async () => request("pitch-0001", 2)],
    ["mismatched", async () => request("pitch-0002")],
    ["unparsable", async () => ({ ...request(), messageBase64: "not-json" })],
  ])("rejects a %s request with the proposal identifiers", async (_name, topicMessage) => {
    await expect(buildDeliberateInput(envelope, { topicMessage }, "0.0.1")).resolves.toEqual({ reject: "REQUEST", pitchId: "pitch-0001", scheduleId: "0.0.123", envelopeBodyHash: "a".repeat(64) });
  });

  it("skips a chunked proposal envelope even when its first chunk parses alone", async () => {
    let read = false;
    await expect(buildDeliberateInput({ ...envelope, chunkTotal: 2 }, { topicMessage: async () => { read = true; return request(); } }, "0.0.1")).resolves.toEqual({ skip: "chunked envelope" });
    expect(read).toBe(false);
  });

  it("skips an invalid proposal envelope without inventing identifiers", async () => {
    await expect(buildDeliberateInput({ ...envelope, messageBase64: "not-json" }, { topicMessage: async () => null }, "0.0.1")).resolves.toEqual({ skip: "invalid envelope" });
  });
});
