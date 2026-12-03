import { evaluatePolicy, type PolicyInput, type PolicyResult } from "./policy.js";

export type ParsedVerdict = { vote: "yes" | "no"; confidence: number; reasons: string[]; parseError?: string };

function invalid(parseError: string): ParsedVerdict {
  return { vote: "no", confidence: 0, reasons: [], parseError };
}

/** Parses exactly one strict verdict object, optionally surrounded by one json fence. */
export function parseLlmVerdict(text: string): ParsedVerdict {
  const trimmed = text.trim();
  if (!trimmed) return invalid("empty verdict");
  const fenced = /^```json\s*\n([\s\S]*?)\n```$/.exec(trimmed);
  const json = fenced ? fenced[1] : trimmed;
  if (json === undefined) return invalid("invalid json fence");
  let value: unknown;
  try { value = JSON.parse(json); } catch { return invalid("verdict is not one JSON object"); }
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return invalid("verdict must be an object");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 3 || !["vote", "confidence", "reasons"].every((key) => keys.includes(key))) return invalid("verdict has wrong keys");
  if (record.vote !== "yes" && record.vote !== "no") return invalid("vote must be yes or no");
  if (typeof record.confidence !== "number" || !Number.isFinite(record.confidence) || record.confidence < 0 || record.confidence > 1) return invalid("confidence must be 0..1");
  if (!Array.isArray(record.reasons) || record.reasons.length < 1 || record.reasons.length > 3 || record.reasons.some((reason) => typeof reason !== "string" || Array.from(reason).length > 200)) return invalid("reasons must contain 1-3 short strings");
  return { vote: record.vote, confidence: record.confidence, reasons: record.reasons as string[] };
}

/** Workers evaluate policy before LLM invocation and skip the LLM entirely on a refusal. */
export function decide(policyInputAtSignTime: PolicyInput, llmText: string | null): { vote: "yes" | "no"; policy: PolicyResult; llm: ParsedVerdict | null } {
  const policy = evaluatePolicy(policyInputAtSignTime);
  if (llmText === null) return { vote: "no", policy, llm: null };
  const llm = parseLlmVerdict(llmText);
  return { vote: policy.ok && llm.vote === "yes" ? "yes" : "no", policy, llm };
}
