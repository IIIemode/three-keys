import { createRequire } from "node:module";
import type { MirrorSchedule } from "@three-keys/application";
import type { ScheduledSwapBody } from "@three-keys/domain";
import { decodeFunctionData, encodeFunctionData, getAddress, parseAbi, toFunctionSelector } from "viem";

const requireFromSdk = createRequire(createRequire(import.meta.url).resolve("@hiero-ledger/sdk"));
const { proto } = requireFromSdk("@hiero-ledger/proto") as { proto: { SchedulableTransactionBody: { decode(bytes: Uint8Array): any } } };

export const routerAbi = parseAbi([
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
]);
const selector = toFunctionSelector(routerAbi[0]);

function big(value: unknown): bigint {
  return value == null ? 0n : BigInt(String(value));
}

function bytesHex(bytes: Uint8Array | undefined): `0x${string}` {
  return `0x${Buffer.from(bytes ?? []).toString("hex")}`;
}

function entityId(id: any): string | null {
  if (id == null) return null;
  const num = id.contractNum ?? id.accountNum;
  if (num == null) return null;
  return `${big(id.shardNum)}.${big(id.realmNum)}.${big(num)}`;
}

/** Converts a Hedera numeric entity id to its long-zero EVM address. */
export function entityIdToLongZero(id: string): `0x${string}` {
  const [shard, realm, num] = id.split(".").map(BigInt);
  if (shard === undefined || realm === undefined || num === undefined) throw new Error("invalid Hedera entity id");
  return getAddress(`0x${shard.toString(16).padStart(8, "0")}${realm.toString(16).padStart(16, "0")}${num.toString(16).padStart(16, "0")}`).toLowerCase() as `0x${string}`;
}

/** Decodes the protobuf payload supplied by a mirror schedule. It never throws. */
export function toScheduledSwapBody(schedule: MirrorSchedule): { body: ScheduledSwapBody } | { error: string } {
  if (schedule.expirationSec === null) return { error: "schedule expiration is missing" };
  try {
    const raw = proto.SchedulableTransactionBody.decode(Buffer.from(schedule.transactionBodyBase64, "base64"));
    if (raw.data !== "contractCall") return { error: "scheduled body is not contractCall" };
    if ((raw.maxCustomFees ?? []).length !== 0) return { error: "scheduled body has custom fees" };
    const call = raw.contractCall;
    const contractId = entityId(call?.contractID);
    if (contractId === null) return { error: "contract id is missing" };
    const explicitAddress = call.contractID?.evmAddress?.length ? bytesHex(call.contractID.evmAddress) : null;
    const data = bytesHex(call.functionParameters);
    let decoded: ReturnType<typeof decodeFunctionData>;
    try {
      decoded = decodeFunctionData({ abi: routerAbi, data });
    } catch {
      return { error: "contract ABI decoding failed" };
    }
    if (decoded.functionName !== "swapExactETHForTokens") return { error: "contract ABI decoding failed" };
    const [amountOutMin, path, recipient, deadline] = decoded.args as readonly [bigint, readonly `0x${string}`[], `0x${string}`, bigint];
    const encoded = encodeFunctionData({
      abi: routerAbi,
      functionName: "swapExactETHForTokens",
      args: [amountOutMin, path, recipient, deadline],
    });
    return {
      body: {
        scheduleId: schedule.scheduleId,
        payerAccountId: schedule.payerAccountId,
        contractEvmAddress: (explicitAddress ?? entityIdToLongZero(contractId)).toLowerCase(),
        functionSelector: selector.toLowerCase(),
        path: path.map((address) => address.toLowerCase()),
        recipientEvmAddress: recipient.toLowerCase(),
        payableTinybar: big(call.amount),
        maxTransactionFeeTinybar: big(raw.transactionFee),
        amountOutMin,
        deadlineSec: deadline,
        gas: big(call.gas),
        scheduleMemo: schedule.memo,
        expirationSec: schedule.expirationSec,
        waitForExpiry: schedule.waitForExpiry,
        strictDecode: encoded.toLowerCase() === data.toLowerCase(),
      },
    };
  } catch {
    return { error: "scheduled body protobuf decoding failed" };
  }
}
