import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OpenAiCompatibleLlm } from "./openAiCompatible.js";

async function config(overrides: Partial<ConstructorParameters<typeof OpenAiCompatibleLlm>[0]> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "three-keys-llm-"));
  return { baseUrl: "https://example.test/chat", authEnv: "TEST_LLM_KEY", authScheme: "Bearer" as const, model: "configured-model", maxTokens: 8_000, maxTokensParam: "max_tokens" as const, timeoutMs: 20, llmDailyCapTotal: 2, llmDailyCapPerVisitor: 1, counterPath: join(dir, "counter.json"), ...overrides };
}

describe("OpenAiCompatibleLlm", () => {
  it("rejects max_tokens below the reasoning minimum", async () => {
    const c = await config({ maxTokens: 7_999 });
    expect(() => new OpenAiCompatibleLlm(c, "test-key")).toThrow("maxTokens must be at least 8000");
  });
  it("returns null after abort timeout", async () => {
    const c = await config(); const request = async (_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    await expect(new OpenAiCompatibleLlm(c, "test-key", request as typeof fetch).complete({ system: "s", user: "u", visitorId: "A" })).resolves.toBeNull();
  });
  it("returns null for empty completion text", async () => {
    const c = await config(); const request = async () => new Response(JSON.stringify({ choices: [{ message: { content: "  " } }] }), { status: 200 });
    await expect(new OpenAiCompatibleLlm(c, "test-key", request as typeof fetch).complete({ system: "s", user: "u", visitorId: "A" })).resolves.toBeNull();
  });
  it("does not fetch when the persisted total daily cap is reached", async () => {
    const c = await config({ llmDailyCapTotal: 1 }); await writeFile(c.counterPath, JSON.stringify({ day: "2026-12-03", total: 1, visitors: { A: 1 } })); let called = false;
    const llm = new OpenAiCompatibleLlm(c, "test-key", (async () => { called = true; return new Response(); }) as typeof fetch, () => new Date("2026-12-03T12:00:00Z"));
    await expect(llm.complete({ system: "s", user: "u", visitorId: "B" })).resolves.toBeNull(); expect(called).toBe(false);
  });
  it("sends the configured max_tokens to the provider", async () => {
    const c = await config({ maxTokens: 8_123 }); let requestBody = "";
    const request = async (_url: string | URL | Request, init?: RequestInit) => { requestBody = String(init?.body); return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] })); };
    await new OpenAiCompatibleLlm(c, "test-key", request as typeof fetch).complete({ system: "s", user: "u", visitorId: "A" });
    expect(JSON.parse(requestBody).max_tokens).toBe(8_123);
  });
  it("uses the configured authorization scheme and token parameter", async () => {
    const c = await config({ authScheme: "Key", maxTokensParam: "max_completion_tokens" }); let headers: HeadersInit | undefined; let body = "";
    const request = async (_url: string | URL | Request, init?: RequestInit) => { headers = init?.headers; body = String(init?.body); return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] })); };
    await new OpenAiCompatibleLlm(c, "not-in-logs", request as typeof fetch).complete({ system: "s", user: "u", visitorId: "A" });
    expect(headers).toMatchObject({ authorization: "Key not-in-logs" }); expect(JSON.parse(body).max_completion_tokens).toBe(8_000);
  });
  it("logs an HTTP failure without the key", async () => {
    const c = await config(); const logs: string[] = [];
    await new OpenAiCompatibleLlm(c, "never-log-this", (async () => new Response("bad", { status: 400 })) as typeof fetch, () => new Date(), (line) => logs.push(line)).complete({ system: "s", user: "u", visitorId: "A" });
    expect(logs).toEqual(["llm http 400"]); expect(logs.join(" ")).not.toContain("never-log-this");
  });
  it("enforces the per-visitor cap without blocking another visitor", async () => {
    const c = await config({ llmDailyCapTotal: 3, llmDailyCapPerVisitor: 1 }); let calls = 0;
    const llm = new OpenAiCompatibleLlm(c, "test-key", (async () => { calls += 1; return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] })); }) as typeof fetch);
    await llm.complete({ system: "s", user: "u", visitorId: "A" });
    await expect(llm.complete({ system: "s", user: "u", visitorId: "A" })).resolves.toBeNull();
    await llm.complete({ system: "s", user: "u", visitorId: "B" });
    expect(calls).toBe(2);
  });
  it("retains caps across adapter restarts and resets them on a new UTC day", async () => {
    const c = await config({ llmDailyCapTotal: 1, llmDailyCapPerVisitor: 1 }); let calls = 0;
    const request = async () => { calls += 1; return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] })); };
    await new OpenAiCompatibleLlm(c, "test-key", request as typeof fetch, () => new Date("2026-12-03T23:59:00Z")).complete({ system: "s", user: "u", visitorId: "A" });
    await expect(new OpenAiCompatibleLlm(c, "test-key", request as typeof fetch, () => new Date("2026-12-03T23:59:30Z")).complete({ system: "s", user: "u", visitorId: "B" })).resolves.toBeNull();
    await new OpenAiCompatibleLlm(c, "test-key", request as typeof fetch, () => new Date("2026-12-04T00:00:00Z")).complete({ system: "s", user: "u", visitorId: "A" });
    expect(calls).toBe(2);
  });
});
