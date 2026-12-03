import { createRequire } from "node:module";
import type { MirrorSchedule } from "@three-keys/application";
import type { ScheduledSwapBody } from "@three-keys/domain";
import { decodeFunctionData, encodeFunctionData, getAddress, parseAbi, toFunctionSelector } from "viem";

const requireFromSdk = createRequire(createRequire(import.meta.url).resolve("@hiero-ledger/sdk"));
const { proto } = requireFromSdk("@hiero-ledger/proto") as { proto: { SchedulableTransactionBody: { decode(bytes: any): any } } };
const { Reader } = requireFromSdk("protobufjs/minimal.js") as { Reader: { create(bytes: Uint8Array): { discardUnknown: boolean } } };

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

function hasUnknowns(value: any): boolean {
  return Array.isArray(value?.$unknowns) && value.$unknowns.length > 0;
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
    const reader = Reader.create(Buffer.from(schedule.transactionBodyBase64, "base64"));
    reader.discardUnknown = false;
    const raw = proto.SchedulableTransactionBody.decode(reader);
    if (hasUnknowns(raw)) return { error: "scheduled body has unknown fields" };
    if (raw.data !== "contractCall") return { error: "scheduled body is not contractCall" };
    if ((raw.maxCustomFees ?? []).length !== 0) return { error: "scheduled body has custom fees" };
    const call = raw.contractCall;
    if (hasUnknowns(call)) return { error: "contract call has unknown fields" };
    if (hasUnknowns(call?.contractID)) return { error: "contract id has unknown fields" };
    const contractId = entityId(call?.contractID);
    if (contractId === null) return { error: "contract id is missing" };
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
        contractEvmAddress: entityIdToLongZero(contractId).toLowerCase(),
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
