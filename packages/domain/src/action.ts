export type SwapTarget = "USDC" | "SAUCE";

export type SwapAction = {
  kind: "swap";
  to: SwapTarget;
  amountTinybar: bigint;
};

export type Pitch = {
  pitchId: string;
  action: SwapAction;
  thesis: string;
};

/** Largest UTF-8 encoded thesis that keeps a worst-case request in one HCS chunk. */
export const MAX_THESIS_UTF8_BYTES = 700;

type ParseResult = Pitch | { error: string };

function error(message: string): ParseResult {
  return { error: message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

/** Parses untrusted pitch input with a deliberately closed schema. */
export function parsePitch(raw: unknown): ParseResult {
  if (!isRecord(raw) || !hasOnlyKeys(raw, ["pitchId", "action", "thesis"])) {
    return error("pitch must be an object with only pitchId, action and thesis");
  }
  if (typeof raw.pitchId !== "string" || !/^[a-z0-9-]{8,64}$/.test(raw.pitchId)) {
    return error("pitchId must be 8-64 lowercase letters, digits or hyphens");
  }
  if (!isRecord(raw.action) || !hasOnlyKeys(raw.action, ["kind", "to", "amountTinybar"])) {
    return error("action must contain only kind, to and amountTinybar");
  }
  if (raw.action.kind !== "swap") return error("action kind must be swap");
  if (raw.action.to !== "USDC" && raw.action.to !== "SAUCE") return error("action target is not whitelisted");
  if (
    typeof raw.action.amountTinybar !== "string" ||
    !/^[1-9][0-9]{0,29}$/.test(raw.action.amountTinybar)
  ) {
    return error("amountTinybar must be a positive decimal string of at most 30 digits");
  }
  if (typeof raw.thesis !== "string" || Array.from(raw.thesis).length < 1 || Array.from(raw.thesis).length > 500) {
    return error("thesis must contain 1-500 code points");
  }
  if (new TextEncoder().encode(JSON.stringify(raw.thesis)).byteLength > MAX_THESIS_UTF8_BYTES) {
    return error(`thesis JSON must be at most ${MAX_THESIS_UTF8_BYTES} UTF-8 bytes`);
  }
  return {
    pitchId: raw.pitchId,
    action: { kind: "swap", to: raw.action.to, amountTinybar: BigInt(raw.action.amountTinybar) },
    thesis: raw.thesis,
  };
}
