import { readFileSync } from "node:fs";
import type { LlmPort } from "@three-keys/application";
import { writeAtomicJson } from "../store/atomicJson.js";
import { AsyncMutex } from "../store/asyncMutex.js";

export type OpenAiCompatibleConfig = {
  baseUrl: string;
  authEnv: string;
  authScheme: "Bearer" | "Key";
  model: string;
  maxTokens: number;
  maxTokensParam: "max_tokens" | "max_completion_tokens";
  timeoutMs: number;
  llmDailyCapTotal: number;
  llmDailyCapPerVisitor: number;
  counterPath: string;
};

type Counter = { day: string; total: number; visitors: Record<string, number> };

function loadCounter(path: string): Counter {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const record = parsed as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null || typeof record.day !== "string" || typeof record.total !== "number" || !Number.isSafeInteger(record.total) || record.total < 0 || typeof record.visitors !== "object" || record.visitors === null || Array.isArray(record.visitors) || Object.values(record.visitors).some((calls) => typeof calls !== "number" || !Number.isSafeInteger(calls) || calls < 0)) throw new Error("invalid LLM counter");
    return parsed as Counter;
  } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { day: "", total: 0, visitors: {} }; throw error; }
}

export class OpenAiCompatibleLlm implements LlmPort {
  private counter: Counter;
  private readonly mutex = new AsyncMutex();
  constructor(private readonly config: OpenAiCompatibleConfig, private readonly authValue: string, private readonly request: typeof fetch = fetch, private readonly now: () => Date = () => new Date(), private readonly log: (message: string) => void = () => {}) {
    if (!Number.isSafeInteger(config.maxTokens) || config.maxTokens < 8_000) throw new Error("maxTokens must be at least 8000");
    if (!Number.isSafeInteger(config.llmDailyCapTotal) || config.llmDailyCapTotal < 0 || !Number.isSafeInteger(config.llmDailyCapPerVisitor) || config.llmDailyCapPerVisitor < 0) throw new Error("LLM daily caps must be non-negative safe integers");
    this.counter = loadCounter(config.counterPath);
  }
  async complete(input: { system: string; user: string; visitorId: string }): Promise<string | null> {
    const allowed = await this.mutex.run(async () => {
      const day = this.now().toISOString().slice(0, 10);
      if (this.counter.day !== day) this.counter = { day, total: 0, visitors: {} };
      const visitorCalls = this.counter.visitors[input.visitorId] ?? 0;
      if (this.counter.total >= this.config.llmDailyCapTotal || visitorCalls >= this.config.llmDailyCapPerVisitor) return false;
      this.counter = { ...this.counter, total: this.counter.total + 1, visitors: { ...this.counter.visitors, [input.visitorId]: visitorCalls + 1 } };
      await writeAtomicJson(this.config.counterPath, this.counter);
      return true;
    });
    if (!allowed) { this.safeLog("cap reached"); return null; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await this.request(this.config.baseUrl, { method: "POST", headers: { "content-type": "application/json", authorization: `${this.config.authScheme} ${this.authValue}` }, body: JSON.stringify({ model: this.config.model, messages: [{ role: "system", content: input.system }, { role: "user", content: input.user }], [this.config.maxTokensParam]: this.config.maxTokens }), signal: controller.signal });
      if (!response.ok) { this.safeLog(`http ${response.status}`); return null; }
      let body: { choices?: { message?: { content?: unknown } }[] };
      try { body = await response.json() as { choices?: { message?: { content?: unknown } }[] }; } catch { this.safeLog("unparsable body"); return null; }
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.trim() === "") { this.safeLog("empty content"); return null; }
      return content;
    } catch (error) { this.safeLog(error instanceof DOMException && error.name === "AbortError" ? "timeout" : "network"); return null; } finally { clearTimeout(timer); }
  }
  private safeLog(message: string): void { try { this.log(`llm ${message}`); } catch { /* logging cannot take down a signer */ } }
}
