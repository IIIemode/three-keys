import { readFileSync } from "node:fs";
import type { LlmPort } from "@three-keys/application";
import { writeAtomicJson } from "../store/atomicJson.js";

export type OpenAiCompatibleConfig = {
  baseUrl: string;
  authHeaderName: string;
  authHeaderValue: string;
  model: string;
  maxTokens: number;
  timeoutMs: number;
  dailyCallCap: number;
  counterPath: string;
};

function loadCounter(path: string): { day: string; calls: number } {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const record = parsed as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null || typeof record.day !== "string" || typeof record.calls !== "number" || !Number.isSafeInteger(record.calls) || record.calls < 0) throw new Error("invalid LLM counter");
    return parsed as { day: string; calls: number };
  } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { day: "", calls: 0 }; throw error; }
}

export class OpenAiCompatibleLlm implements LlmPort {
  private counter: { day: string; calls: number };
  constructor(private readonly config: OpenAiCompatibleConfig, private readonly request: typeof fetch = fetch, private readonly now: () => Date = () => new Date()) {
    if (!Number.isSafeInteger(config.maxTokens) || config.maxTokens < 8_000) throw new Error("maxTokens must be at least 8000");
    if (!Number.isSafeInteger(config.dailyCallCap) || config.dailyCallCap < 0) throw new Error("dailyCallCap must be a non-negative safe integer");
    this.counter = loadCounter(config.counterPath);
  }
  async complete(input: { system: string; user: string }): Promise<string | null> {
    const day = this.now().toISOString().slice(0, 10);
    if (this.counter.day !== day) this.counter = { day, calls: 0 };
    if (this.counter.calls >= this.config.dailyCallCap) return null;
    this.counter.calls += 1;
    await writeAtomicJson(this.config.counterPath, this.counter);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await this.request(this.config.baseUrl, { method: "POST", headers: { "content-type": "application/json", [this.config.authHeaderName]: this.config.authHeaderValue }, body: JSON.stringify({ model: this.config.model, messages: [{ role: "system", content: input.system }, { role: "user", content: input.user }], max_tokens: this.config.maxTokens }), signal: controller.signal });
      if (!response.ok) return null;
      const body = await response.json() as { choices?: { message?: { content?: unknown } }[] };
      const content = body.choices?.[0]?.message?.content;
      return typeof content === "string" && content.trim() !== "" ? content : null;
    } catch { return null; } finally { clearTimeout(timer); }
  }
}
