export type Bytes = Uint8Array<ArrayBuffer>;

const urlAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const standardAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const encoder = new TextEncoder();
const strictDecoder = new TextDecoder("utf-8", { fatal: true });

function decodingTable(alphabet: string): Int16Array {
  const table = new Int16Array(128).fill(-1);
  for (const [index, character] of [...alphabet].entries()) {
    table[character.charCodeAt(0)] = index;
  }
  return table;
}

const urlTable = decodingTable(urlAlphabet);
const standardTable = decodingTable(standardAlphabet);

function encode(bytes: Uint8Array, alphabet: string, padded: boolean): string {
  let text = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const chunk = ((bytes[index] ?? 0) << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
    const kept = Math.min(4, Math.ceil(((bytes.length - index) * 4) / 3));
    for (let position = 0; position < kept; position += 1) {
      text += alphabet[(chunk >> (18 - position * 6)) & 63];
    }
  }
  while (padded && text.length % 4 !== 0) {
    text += "=";
  }
  return text;
}

/*
 * Decodes base64 strictly: every character is in the alphabet, the length is
 * one a real encoding has, and the bits a shorter last group leaves over are
 * zero, so one value has exactly one accepted text.
 */
function decode(text: string, table: Int16Array): Bytes | undefined {
  if (text.length % 4 === 1) {
    return undefined;
  }
  const bytes = new Uint8Array(Math.floor((text.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let written = 0;
  for (let index = 0; index < text.length; index += 1) {
    const value = table[text.charCodeAt(index)] ?? -1;
    if (value < 0) {
      return undefined;
    }
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[written] = (buffer >> bits) & 0xff;
      written += 1;
    }
  }
  if ((buffer & ((1 << bits) - 1)) !== 0) {
    return undefined;
  }
  return bytes;
}

export function toB64u(bytes: Uint8Array): string {
  return encode(bytes, urlAlphabet, false);
}

export function fromB64u(text: string): Bytes | undefined {
  return decode(text, urlTable);
}

export function toBase64(bytes: Uint8Array): string {
  return encode(bytes, standardAlphabet, true);
}

export function fromBase64(text: string): Bytes | undefined {
  const unpadded = text.replace(/={1,2}$/, "");
  if (text.length % 4 !== 0 || unpadded.length + ((4 - (unpadded.length % 4)) % 4) !== text.length) {
    return undefined;
  }
  return decode(unpadded, standardTable);
}

export function u32(value: number): Bytes {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

export function readU32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset);
}

export function concatBytes(...parts: Uint8Array[]): Bytes {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

export function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

export function utf8(text: string): Bytes {
  return encoder.encode(text);
}

export function fromUTF8(bytes: Uint8Array): string | undefined {
  try {
    return strictDecoder.decode(bytes);
  } catch {
    return undefined;
  }
}

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length));
}
