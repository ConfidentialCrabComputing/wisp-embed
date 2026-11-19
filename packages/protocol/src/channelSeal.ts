import { concatBytes, readU32, u32 } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";

export function requestPaddedLength(payloadLength: number): number {
  let length = 256;
  while (length < 4 + payloadLength) {
    length *= 2;
  }
  return length;
}

export function eventPaddedLength(payloadLength: number): number {
  return Math.ceil((4 + payloadLength) / 64) * 64;
}

export function pad(payload: Uint8Array, paddedLength: number): Bytes {
  const padLength = paddedLength - 4 - payload.length;
  return concatBytes(u32(padLength), payload, new Uint8Array(padLength));
}

export function unpad(plaintext: Bytes): Bytes | undefined {
  if (plaintext.length < 4) {
    return undefined;
  }
  const padLength = readU32(plaintext, 0);
  if (padLength > plaintext.length - 4) {
    return undefined;
  }
  return plaintext.slice(4, plaintext.length - padLength);
}

export function gcmNonce(counter: number, seq: number): Bytes {
  return concatBytes(u32(0), u32(counter), u32(seq));
}

export async function seal(key: CryptoKey, counter: number, seq: number, plaintext: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: gcmNonce(counter, seq), tagLength: 128 }, key, plaintext));
}

export async function open(key: CryptoKey, counter: number, seq: number, sealed: Bytes): Promise<Bytes | undefined> {
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: gcmNonce(counter, seq), tagLength: 128 }, key, sealed));
  } catch {
    return undefined;
  }
}
