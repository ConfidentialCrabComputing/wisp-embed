import { hkdfSync } from "node:crypto";

export function deriveKey(rootKey: Buffer, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", rootKey, Buffer.alloc(0), purpose, 32));
}
