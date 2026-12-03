import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OpenAiCompatibleLlm } from "./openAiCompatible.js";

async function config(overrides: Partial<ConstructorParameters<typeof OpenAiCompatibleLlm>[0]> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "three-keys-llm-"));
  return { baseUrl: "https://example.test/chat", authHeaderName: "authorization", authHeaderValue: "Bearer x", model: "configured-model", maxTokens: 8_000, timeoutMs: 20, dailyCallCap: 1, counterPath: join(dir, "counter.json"), ...overrides };
}

describe("OpenAiCompatibleLlm", () => {
  it("rejects max_tokens below the reasoning minimum", async () => {
    const c = await config({ maxTokens: 7_999 });
    expect(() => new OpenAiCompatibleLlm(c)).toThrow("maxTokens must be at least 8000");
  });
  it("returns null after abort timeout", async () => {
    const c = await config(); const request = async (_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    await expect(new OpenAiCompatibleLlm(c, request as typeof fetch).complete({ system: "s", user: "u" })).resolves.toBeNull();
  });
  it("returns null for empty completion text", async () => {
    const c = await config(); const request = async () => new Response(JSON.stringify({ choices: [{ message: { content: "  " } }] }), { status: 200 });
    await expect(new OpenAiCompatibleLlm(c, request as typeof fetch).complete({ system: "s", user: "u" })).resolves.toBeNull();
  });
  it("does not fetch when the persisted daily cap is reached", async () => {
    const c = await config(); await writeFile(c.counterPath, JSON.stringify({ day: "2026-12-03", calls: 1 })); let called = false;
    const llm = new OpenAiCompatibleLlm(c, (async () => { called = true; return new Response(); }) as typeof fetch, () => new Date("2026-12-03T12:00:00Z"));
    await expect(llm.complete({ system: "s", user: "u" })).resolves.toBeNull(); expect(called).toBe(false);
  });
  it("sends the configured max_tokens to the provider", async () => {
    const c = await config({ maxTokens: 8_123 }); let requestBody = "";
    const request = async (_url: string | URL | Request, init?: RequestInit) => { requestBody = String(init?.body); return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] })); };
    await new OpenAiCompatibleLlm(c, request as typeof fetch).complete({ system: "s", user: "u" });
    expect(JSON.parse(requestBody).max_tokens).toBe(8_123);
  });
});
