import { describe, expect, it } from "vitest";
import { verdictReceiptIsSuccess } from "./verdictTopic.js";

describe("verdict topic receipt", () => {
  it("refuses a non-SUCCESS receipt before Deliberate can sign", () => {
    expect(verdictReceiptIsSuccess("SUCCESS")).toBe(true);
    expect(verdictReceiptIsSuccess("FAIL_INVALID")).toBe(false);
  });
});
