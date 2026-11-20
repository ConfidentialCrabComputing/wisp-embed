import { fromBase64 } from "@wisp-embed/protocol/channelBytes";
import { quoteReportData } from "@wisp-embed/protocol/tdxReportData";
import { fromHex } from "../../../protocol/tests/fixtures/hex.js";
import type { AttestationEvidence } from "../../src/channelHandshake.js";
import recorded from "../fixtures/proxy-attestation.json" with { type: "json" };
import type { PinSet } from "./attestation.js";

export const recordedPins: PinSet = recorded.measurements;

export function recordedEvidence(change: Partial<AttestationEvidence> = {}): AttestationEvidence {
  const reportData = quoteReportData(fromBase64(recorded.quote) ?? new Uint8Array(0)) ?? new Uint8Array(64);
  return {
    quote: recorded.quote,
    eventLog: recorded.eventLog,
    info: { composeHash: recorded.info.compose_hash, appCompose: recorded.info.app_compose },
    expectedKeyHash: reportData.slice(0, 32),
    nonce: fromHex(recorded.nonce),
    late: () => false,
    ...change,
  };
}
