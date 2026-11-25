import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { z } from "zod";

export const formatVersion = 1;
const nonceBytes = 12;
const tagBytes = 16;
const headerBytes = 1 + nonceBytes + tagBytes;
const strictUTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export class StoredDataIntegrityError extends Error {
  constructor() {
    super("Stored data failed its integrity check");
    this.name = "StoredDataIntegrityError";
  }
}

export function seal(key: Buffer, plaintext: Buffer, associated: Buffer): Buffer {
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(associated);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([formatVersion]), nonce, cipher.getAuthTag(), ciphertext]);
}

export function open(key: Buffer, sealed: Buffer, associated: Buffer): Buffer {
  if (sealed.length < headerBytes || sealed[0] !== formatVersion) {
    throw new StoredDataIntegrityError();
  }
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(1, 1 + nonceBytes));
  decipher.setAAD(associated);
  decipher.setAuthTag(sealed.subarray(1 + nonceBytes, headerBytes));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(headerBytes)), decipher.final()]);
  } catch {
    throw new StoredDataIntegrityError();
  }
}

export function sealText(key: Buffer, text: string, associated: Buffer): Buffer {
  return seal(key, Buffer.from(text, "utf8"), associated);
}

export function openText(key: Buffer, sealed: Buffer, associated: Buffer): string {
  try {
    return strictUTF8.decode(open(key, sealed, associated));
  } catch {
    throw new StoredDataIntegrityError();
  }
}

export function sealJSON(key: Buffer, value: unknown, associated: Buffer): Buffer {
  return sealText(key, JSON.stringify(value), associated);
}

export function openJSON<T extends z.ZodType>(key: Buffer, sealed: Buffer, associated: Buffer, schema: T): z.output<T> {
  const parsed = schema.safeParse(parseJSON(openText(key, sealed, associated)));
  if (!parsed.success) {
    throw new StoredDataIntegrityError();
  }
  return parsed.data;
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new StoredDataIntegrityError();
  }
}
