import { hashCanonical } from "./canonical.js";

export type ScheduledSwapBody = {
  scheduleId: string;
  payerAccountId: string;
  contractEvmAddress: string;
  functionSelector: string;
  path: string[];
  recipientEvmAddress: string;
  payableTinybar: bigint;
  maxTransactionFeeTinybar: bigint;
  amountOutMin: bigint;
  deadlineSec: bigint;
  gas: bigint;
  scheduleMemo: string;
  expirationSec: bigint;
  waitForExpiry: boolean;
  strictDecode: boolean;
};

/** The only permitted hash of a decoded scheduled body. */
export function bodyHash(body: ScheduledSwapBody): string {
  return hashCanonical(body);
}

/** Returns a canonical EVM address or null; it deliberately never throws. */
export function normalizeEvmAddress(value: string): string | null {
  return /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : null;
}

/** Returns a canonical four-byte selector or null; it deliberately never throws. */
export function normalizeSelector(value: string): string | null {
  return /^0x[0-9a-fA-F]{8}$/.test(value) ? value.toLowerCase() : null;
}
