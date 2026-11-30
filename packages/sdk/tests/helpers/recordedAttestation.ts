import { fromBase64 } from "@usewisp/embed-protocol/channelBytes";
import { quoteReportData } from "@usewisp/embed-protocol/tdxReportData";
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

export interface RecordedCollateral {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

export function recordedCollateral(path: string): RecordedCollateral | undefined {
  const entry = recorded.pccs.find((candidate) => candidate.path === path);
  if (!entry) {
    return undefined;
  }
  let body = new TextEncoder().encode(entry.body ?? "");
  if (entry.bodyBase64 !== undefined) {
    body = fromBase64(entry.bodyBase64) ?? new Uint8Array(0);
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(entry.headers)) {
    if (value !== undefined) {
      headers[name] = value;
    }
  }
  return { status: entry.status, headers, body };
}
