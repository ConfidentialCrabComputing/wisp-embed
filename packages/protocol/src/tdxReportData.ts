import { concatBytes } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";

export const quoteReportDataOffset = 568;

export const reportDataBytes = 64;

export function reportData(keyHash: Bytes, nonce: Bytes): Bytes {
  return concatBytes(keyHash, nonce);
}

export function quoteReportData(quote: Bytes): Bytes | undefined {
  if (quote.length < quoteReportDataOffset + reportDataBytes) {
    return undefined;
  }
  return quote.slice(quoteReportDataOffset, quoteReportDataOffset + reportDataBytes);
}
