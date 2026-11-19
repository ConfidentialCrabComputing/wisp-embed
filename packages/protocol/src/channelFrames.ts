import { concatBytes, fromB64u, fromUTF8, readU32, toB64u, u32, utf8 } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";
import { maxDataLineCharacters, minFrameBytes } from "./channelConstants.js";
import { eventPaddedLength, open, pad, requestPaddedLength, seal, unpad } from "./channelSeal.js";

export interface RequestHead {
  method: string;
  path: string;
  headers: Record<string, string>;
}

export interface ResponseHead {
  status: number;
  headers: Record<string, string>;
}

export interface OpenedRequest {
  counter: number;
  head: unknown;
  body: Bytes;
}

export interface OpenedResponseFrame {
  fin: boolean;
  head?: unknown;
  body: Bytes;
}

const finFlag = 0x01;

function withHead(head: Bytes, body: Uint8Array): Bytes {
  return concatBytes(u32(head.length), head, body);
}

function splitHead(payload: Bytes): { head: unknown; body: Bytes } | undefined {
  if (payload.length < 4) {
    return undefined;
  }
  const headLength = readU32(payload, 0);
  if (headLength > payload.length - 4) {
    return undefined;
  }
  const text = fromUTF8(payload.subarray(4, 4 + headLength));
  if (text === undefined) {
    return undefined;
  }
  try {
    return { head: JSON.parse(text) as unknown, body: payload.slice(4 + headLength) };
  } catch {
    return undefined;
  }
}

export function encodeRequestPayload(head: RequestHead, body: Uint8Array): Bytes {
  return withHead(utf8(JSON.stringify({ method: head.method, path: head.path, headers: head.headers })), body);
}

export async function sealRequest(key: CryptoKey, counter: number, payload: Bytes): Promise<Bytes> {
  return concatBytes(u32(counter), await seal(key, counter, 0, pad(payload, requestPaddedLength(payload.length))));
}

export function frameCounter(frame: Bytes): number | undefined {
  if (frame.length < minFrameBytes) {
    return undefined;
  }
  return readU32(frame, 0);
}

export async function openRequest(key: CryptoKey, frame: Bytes): Promise<OpenedRequest | undefined> {
  const counter = frameCounter(frame);
  if (counter === undefined) {
    return undefined;
  }
  const plaintext = await open(key, counter, 0, frame.slice(4));
  const payload = plaintext && unpad(plaintext);
  const parts = payload && splitHead(payload);
  if (!parts) {
    return undefined;
  }
  return { counter, ...parts };
}

export function encodeResponsePayload(fin: boolean, head: ResponseHead | undefined, body: Uint8Array): Bytes {
  let flags = 0;
  if (fin) {
    flags = finFlag;
  }
  if (head) {
    return concatBytes(Uint8Array.of(flags), withHead(utf8(JSON.stringify({ status: head.status, headers: head.headers })), body));
  }
  return concatBytes(Uint8Array.of(flags), body);
}

export function responsePayloadOverhead(head: ResponseHead | undefined): number {
  return encodeResponsePayload(false, head, new Uint8Array(0)).length;
}

export async function sealResponseFrame(key: CryptoKey, counter: number, seq: number, payload: Bytes): Promise<string> {
  return `data: ${toB64u(await seal(key, counter, seq, pad(payload, eventPaddedLength(payload.length))))}\n\n`;
}

/*
 * Opens frame seq of the response to a counter: the data line's value, the
 * seal, the padding, the flags byte (only FIN may be set) and, on frame 0,
 * the head. Anything that fails is a frame that does not open.
 */
export async function openResponseFrame(key: CryptoKey, counter: number, seq: number, value: string): Promise<OpenedResponseFrame | undefined> {
  if (value.length > maxDataLineCharacters) {
    return undefined;
  }
  const sealed = fromB64u(value);
  const plaintext = sealed && (await open(key, counter, seq, sealed));
  const payload = plaintext && unpad(plaintext);
  const flags = payload?.[0];
  if (!payload || flags === undefined || (flags & ~finFlag) !== 0) {
    return undefined;
  }
  const fin = flags === finFlag;
  if (seq > 0) {
    return { fin, body: payload.slice(1) };
  }
  const parts = splitHead(payload.slice(1));
  if (!parts) {
    return undefined;
  }
  return { fin, ...parts };
}
