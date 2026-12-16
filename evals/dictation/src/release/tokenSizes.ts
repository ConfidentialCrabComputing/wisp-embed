import { tagBytes } from "../../../../packages/protocol/src/channelConstants.js";
import { encodeRequestPayload } from "../../../../packages/protocol/src/channelFrames.js";
import { requestPaddedLength } from "../../../../packages/protocol/src/channelSeal.js";

export interface ChunkSizes {
  tokenBytes: number;
  innerRequestBytes: number;
  paddedBytes: number;
  frameBytes: number;
}

export interface Bandwidth {
  chunksPerSecond: number;
  bytesPerSecond: number;
  bitsPerSecond: number;
  audioBytesPerSecond: number;
  overheadRatio: number;
  catchUpInFlight: number;
  inFlightBytes: number;
}

const encoder = new TextEncoder();

const counterBytes = 4;

export const externalIDCharacters = 256;

export function sdkChunkHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/octet-stream" };
}

export function chunkSizes(token: string, path: string, audioBytes: number): ChunkSizes {
  const payload = encodeRequestPayload({ method: "PUT", path, headers: sdkChunkHeaders(token) }, new Uint8Array(audioBytes));
  const paddedBytes = requestPaddedLength(payload.length);
  return { tokenBytes: encoder.encode(token).byteLength, innerRequestBytes: payload.length, paddedBytes, frameBytes: counterBytes + paddedBytes + tagBytes };
}

export function bandwidthOf(frameBytes: number, chunksPerSecond: number, catchUpInFlight: number, audioBytes: number): Bandwidth {
  const bytesPerSecond = frameBytes * chunksPerSecond;
  const audioBytesPerSecond = audioBytes * chunksPerSecond;
  return { chunksPerSecond, bytesPerSecond, bitsPerSecond: bytesPerSecond * 8, audioBytesPerSecond, overheadRatio: bytesPerSecond / audioBytesPerSecond, catchUpInFlight, inFlightBytes: frameBytes * catchUpInFlight };
}

export function largestPromptVariables(name: string, capBytes: number): Record<string, string> {
  const emptyBytes = encoder.encode(JSON.stringify({ [name]: "" })).byteLength;
  return { [name]: "a".repeat(capBytes - emptyBytes) };
}

export function longestExternalID(): string {
  return "\u0001".repeat(externalIDCharacters);
}
