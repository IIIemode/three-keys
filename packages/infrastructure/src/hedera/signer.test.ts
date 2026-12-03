import { describe, expect, it } from "vitest";
import { signerStatusMeansSigned } from "./signer.js";

describe("signer status mapping", () => {
  it.each(["SUCCESS", "NO_NEW_VALID_SIGNATURES", "SCHEDULE_ALREADY_EXECUTED"])("treats %s as a durable vote", (status) => expect(signerStatusMeansSigned(status)).toBe(true));
  it("does not treat a deleted schedule as signed", () => expect(signerStatusMeansSigned("SCHEDULE_ALREADY_DELETED")).toBe(false));
});
