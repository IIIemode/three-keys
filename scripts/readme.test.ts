import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("README live demo section", () => {
  const readme = read("README.md");
  it("links the public URL from the deploy config and leaves no placeholder", () => {
    const { publicUrl } = JSON.parse(read("deploy/web.json")) as { publicUrl: string };
    expect(readme).toContain(publicUrl); expect(readme).not.toMatch(/<[A-Z_]*URL>/);
  });
  it("claims only that the private key stays in the browser, never the signature", () => {
    expect(readme).toContain("private key never leaves the browser"); expect(readme).not.toMatch(/signature[^.\n]*never leave/i);
  });
  it("promises no second payment only for a retry with the same key, settled by the stored transaction id", () => {
    expect(readme).not.toMatch(/never pays twice/i);
    expect(readme).toContain("a retry with the same key does not pay for a second account");
    expect(readme).toContain("stored before it is sent"); expect(readme).toContain("180 s");
  });
});
