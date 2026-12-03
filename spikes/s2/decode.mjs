// Reference decoder for a scheduled SaucerSwap V1 swap, as the mirror node serves it.
// Pure functions: no network, no clock, no keys. The production domain decoder ports this.
//
//   decodeSchedulableBody(base64)  -> what the network will execute (from `transaction_body`)
//   decodeMirrorSchedule(json)     -> the above + schedule-level fields (payer, memo, admin key, expiry)
//
// Schedule-level fields (payer, schedule memo, admin key, expiration) are NOT inside
// SchedulableTransactionBody; the mirror node returns them next to it in /api/v1/schedules/{id}.
import { createRequire } from "node:module";
import { decodeFunctionData, parseAbi, toFunctionSelector, getAddress } from "viem";

const requireFromSdk = createRequire(createRequire(import.meta.url).resolve("@hiero-ledger/sdk"));
const { proto } = requireFromSdk("@hiero-ledger/proto");

export const ROUTER_ABI = parseAbi([
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
]);
export const SWAP_EXACT_ETH_FOR_TOKENS = toFunctionSelector(ROUTER_ABI[0]); // 0x7ff36ab5

const big = (v) => (v == null ? 0n : BigInt(v.toString())); // protobufjs Long | number -> bigint
const entityId = (id) => (id ? `${big(id.shardNum)}.${big(id.realmNum)}.${big(id.contractNum ?? id.accountNum)}` : null);
const hex = (bytes) => "0x" + Buffer.from(bytes ?? []).toString("hex");

/** 0x000...00NNNN (long-zero) -> "0.0.N"; anything else -> null. */
export function longZeroToEntityId(address) {
  const a = address.toLowerCase().replace(/^0x/, "");
  if (a.length !== 40 || !a.startsWith("0".repeat(24))) return null;
  const shard = BigInt("0x" + a.slice(0, 8));
  const realm = BigInt("0x" + a.slice(8, 24));
  return `${shard}.${realm}.${BigInt("0x" + a.slice(24))}`;
}

/** "0.0.N" -> checksummed long-zero EVM address. */
export function entityIdToLongZero(id) {
  const [s, r, n] = id.split(".").map(BigInt);
  return getAddress("0x" + s.toString(16).padStart(8, "0") + r.toString(16).padStart(16, "0") + n.toString(16).padStart(16, "0"));
}

/**
 * Decode base64 SchedulableTransactionBody bytes.
 * Returns a plain object; amounts are bigint (tinybar for HBAR, token base units for tokens).
 * Any body that is not a ContractCall is returned with `kind` set and `contractCall: null`.
 */
export function decodeSchedulableBody(base64) {
  const body = proto.SchedulableTransactionBody.decode(Buffer.from(base64, "base64"));
  const kind = body.data ?? null; // protobufjs oneof name, e.g. "contractCall", "cryptoTransfer"
  const out = {
    kind,
    maxTransactionFeeTinybar: big(body.transactionFee),
    innerMemo: body.memo ?? "",
    maxCustomFees: (body.maxCustomFees ?? []).length,
    contractCall: null,
  };
  if (kind !== "contractCall") return out;

  const cc = body.contractCall;
  const data = hex(cc.functionParameters);
  const call = {
    contractId: entityId(cc.contractID),
    contractEvmAddress: cc.contractID?.evmAddress?.length ? hex(cc.contractID.evmAddress) : null,
    gas: big(cc.gas),
    payableTinybar: big(cc.amount),
    selector: data.slice(0, 10),
    functionParametersHex: data,
    functionName: null,
    args: null,
    abiError: null,
  };
  try {
    const { functionName, args } = decodeFunctionData({ abi: ROUTER_ABI, data });
    const [amountOutMin, path, to, deadline] = args;
    call.functionName = functionName;
    call.args = {
      amountOutMin,
      path: path.map((a) => a.toLowerCase()),
      pathEntityIds: path.map(longZeroToEntityId),
      to: to.toLowerCase(),
      toEntityId: longZeroToEntityId(to),
      deadline, // unix seconds
    };
  } catch (e) {
    call.abiError = e.shortMessage ?? e.message;
  }
  out.contractCall = call;
  return out;
}

/** Decode a mirror-node /api/v1/schedules/{id} JSON object into one flat record. */
export function decodeMirrorSchedule(s) {
  return {
    scheduleId: s.schedule_id,
    payerAccountId: s.payer_account_id,
    creatorAccountId: s.creator_account_id,
    scheduleMemo: s.memo,
    adminKey: s.admin_key ? { type: s.admin_key._type, key: s.admin_key.key } : null,
    expirationTime: s.expiration_time, // "seconds.nanos" or null (= network default)
    waitForExpiry: s.wait_for_expiry,
    executedTimestamp: s.executed_timestamp,
    deleted: s.deleted,
    signaturePrefixes: (s.signatures ?? []).map((g) => g.public_key_prefix),
    body: decodeSchedulableBody(s.transaction_body),
  };
}
