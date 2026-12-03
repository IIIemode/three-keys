import { PublicKey } from "@hiero-ledger/sdk";
import type { VerdictVerifierPort } from "@three-keys/application";

/** Verifies the canonical bytes used by HederaVerdictTopic, never HCS raw JSON. */
export class HederaVerdictVerifier implements VerdictVerifierPort {
  verify(publicKeyHex: string, payloadJson: string, signatureHex: string): boolean {
    try { return PublicKey.fromStringECDSA(publicKeyHex).verify(new TextEncoder().encode(payloadJson), Buffer.from(signatureHex, "hex")); }
    catch { return false; }
  }
}
