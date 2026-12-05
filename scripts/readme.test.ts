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
  it("promises no second payment only for a retry with the key the demo page saves before the request, settled by the stored transaction id", () => {
    expect(readme).not.toMatch(/never pays twice/i);
    expect(readme).toContain("saves its key in the browser before it asks for an account");
    expect(readme).toContain("a retry with the same key does not pay for a second account");
    expect(readme).toContain("stored before it is sent"); expect(readme).toContain("180 s");
  });
  it("states the per-client limit as the code applies it: a client address, no quota behind a private or proxy address, attempts counted", () => {
    expect(readme).not.toContain("3 per IP per day");
    expect(readme).toContain("3 per day for each client address (an IPv4 address, or an IPv6 /64)");
    expect(readme).toContain("only through a private or proxy address has no per-address quota, only the totals");
    expect(readme).toContain("each creation attempt counts");
    expect(readme).toContain("an address the operator lists in a server-side exemption file kept outside the repository");
  });
});

describe("README evidence links into scripts/setup/ens.sh", () => {
  const lines = read("scripts/setup/ens.sh").split("\n");
  const readme = read("README.md");
  it("the profile records link spans the agent records call, from ensure_records to addr(60)", () => {
    const match = /ens\.sh#L(\d+)-L(\d+)`\]\(scripts\/setup\/ens\.sh#L\1-L\2\)/.exec(readme);
    expect(match).not.toBeNull();
    expect(lines[Number(match![1]) - 1]).toContain('ensure_records "$(agent_name "$l")"');
    expect(lines[Number(match![2]) - 1]).toContain('"addr(60)" "$(agent_addr "$l")"');
  });
  it("the last-verdict link opens the roles step", () => {
    const match = /ens\.sh#L(\d+)`\]\(scripts\/setup\/ens\.sh#L\1\)/.exec(readme);
    expect(match).not.toBeNull();
    expect(lines[Number(match![1]) - 1]).toContain("# --- 4. roles: each agent gets `last-verdict`");
  });
});
