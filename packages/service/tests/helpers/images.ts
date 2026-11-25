import { readFileSync } from "node:fs";

export const invoicePNG = readFileSync(new URL("../../../../evals/chat/data/invoice-kestrel.png", import.meta.url));

export function base64Of(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function messageImage(bytes: Uint8Array, mediaType: string): { mediaType: string; data: string } {
  return { mediaType, data: base64Of(bytes) };
}
