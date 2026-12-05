import { describe, expect, it } from "vitest";
import { webSponsorKeyPlan } from "./webSponsorKey.js";

describe("web sponsor key plan across crash points", () => {
  it("generates a key only on a clean first run", () => expect(webSponsorKeyPlan(false, false)).toBe("generate"));
  it("loads the existing key after a crash between the key write and the pending record", () => expect(webSponsorKeyPlan(true, false)).toBe("load"));
  it("loads the existing key after a crash between the pending record and the send", () => expect(webSponsorKeyPlan(true, true)).toBe("load"));
  it("stops when a creation is pending but its key file is gone", () => expect(webSponsorKeyPlan(false, true)).toBe("stop"));
});
