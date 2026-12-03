import { evaluatePolicy, type PolicyInput, type PolicyResult } from "./policy.js";

export type ParsedVerdict = { vote: "yes" | "no"; confidence: number; reasons: string[]; parseError?: string };

export const MAX_REASONS_JSON_BYTES = 640;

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
  if (json.includes("\\u")) return invalid("unicode escapes are not allowed in a verdict");
  for (const key of ["vote", "confidence", "reasons"]) {
    if ((json.match(new RegExp(`"${key}"\\s*:`, "g")) ?? []).length > 1) return invalid(`duplicate ${key} key`);
  }
  let value: unknown;
  try { value = JSON.parse(json); } catch { return invalid("verdict is not one JSON object"); }
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return invalid("verdict must be an object");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 3 || !["vote", "confidence", "reasons"].every((key) => keys.includes(key))) return invalid("verdict has wrong keys");
  if (record.vote !== "yes" && record.vote !== "no") return invalid("vote must be yes or no");
  if (typeof record.confidence !== "number" || !Number.isFinite(record.confidence) || record.confidence < 0 || record.confidence > 1) return invalid("confidence must be 0..1");
  if (!Array.isArray(record.reasons) || record.reasons.length < 1 || record.reasons.length > 3 || record.reasons.some((reason) => typeof reason !== "string" || Array.from(reason).length > 200)) return invalid("reasons must contain 1-3 short strings");
  // The signed verdict envelope must fit one HCS message (1024 bytes): bound the reasons as they are serialized
  // (JSON escaping included), in UTF-8 bytes, not characters. The envelope builder asserts the total size.
  if (new TextEncoder().encode(JSON.stringify(record.reasons)).length > MAX_REASONS_JSON_BYTES) return invalid(`reasons exceed ${MAX_REASONS_JSON_BYTES} serialized UTF-8 bytes`);
  return { vote: record.vote, confidence: record.confidence, reasons: record.reasons as string[] };
}

/**
 * Workers evaluate policy before LLM invocation and skip the LLM entirely on a refusal.
 * A worker persists its own `{ pitchId, scheduleId }` decision before the LLM call;
 * this sign-time recheck removes only that exact record, while all other replay
 * records still refuse. Callers must not remove any other prior decision.
 */
export function decide(policyInputAtSignTime: PolicyInput, llmText: string | null): { vote: "yes" | "no"; policy: PolicyResult; llm: ParsedVerdict | null } {
  const { pitch, body } = policyInputAtSignTime;
  const policy = evaluatePolicy({
    ...policyInputAtSignTime,
    priorDecisions: policyInputAtSignTime.priorDecisions.filter((decision) => decision.pitchId !== pitch.pitchId || decision.scheduleId !== body.scheduleId),
  });
  if (llmText === null) return { vote: "no", policy, llm: null };
  const llm = parseLlmVerdict(llmText);
  return { vote: policy.ok && llm.vote === "yes" ? "yes" : "no", policy, llm };
}
