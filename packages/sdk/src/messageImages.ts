import { imageMediaTypeSchema } from "@usewisp/embed-protocol/image";
import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import type { MessageImage } from "@usewisp/embed-protocol/image";
import { imageMediaTypes, readImageHeader } from "@usewisp/embed-protocol/imageHeader";
import { maxMessageBytes } from "@usewisp/embed-protocol/turn";
import { expectOK, failureFromError, RequestFailed } from "./transport.js";
import type { Transport } from "./transport.js";
import type { TurnDraft } from "./conversationState.js";

export type InvalidMessageReason = "textTooLong" | "imagesNotReadable" | "tooManyImages" | "imageTypeNotAllowed" | "imageTooLarge" | "imageTypeMismatch" | "imageTruncated" | "imageMalformed";

export class InvalidMessage extends Error {
  constructor(
    readonly reason: InvalidMessageReason,
    readonly imageIndex?: number,
  ) {
    super(reason);
    this.name = "InvalidMessage";
  }
}

const encoder = new TextEncoder();
const base64ChunkBytes = 0x8000;
const defectReasons = { notAnImage: "imageTypeMismatch", truncated: "imageTruncated", malformed: "imageMalformed" } as const;

export function checkedText(text: string): string {
  if (encoder.encode(text).byteLength > maxMessageBytes) {
    throw new InvalidMessage("textTooLong");
  }
  return text;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += base64ChunkBytes) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + base64ChunkBytes));
  }
  return btoa(binary);
}

async function encodedImage(file: Blob, index: number, limits: Capabilities["images"]): Promise<MessageImage> {
  const declared = imageMediaTypeSchema.safeParse(file.type);
  if (!declared.success) {
    throw new InvalidMessage("imageTypeNotAllowed", index);
  }
  if (file.size > limits.maxImageBytes) {
    throw new InvalidMessage("imageTooLarge", index);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = readImageHeader(bytes);
  if (typeof header === "string") {
    throw new InvalidMessage(defectReasons[header], index);
  }
  if (header.mediaType !== declared.data) {
    throw new InvalidMessage("imageTypeMismatch", index);
  }
  return { mediaType: declared.data, data: base64(bytes) };
}

async function encodedImages(files: Blob[], capabilities: () => Promise<Capabilities>): Promise<MessageImage[]> {
  const { images: limits } = await capabilities();
  if (!limits.readable) {
    throw new InvalidMessage("imagesNotReadable");
  }
  if (files.length > limits.maxImagesPerMessage) {
    throw new InvalidMessage("tooManyImages");
  }
  const images: MessageImage[] = [];
  for (const [index, file] of files.entries()) {
    images.push(await encodedImage(file, index, limits));
  }
  return images;
}

export function imageMessage(request: TurnDraft, text: string, files: Blob[], capabilities: () => Promise<Capabilities>, admit: () => void): Promise<TurnDraft> | undefined {
  if (files.length === 0) {
    return undefined;
  }
  return encodedImages(files, capabilities).then((images) => {
    admit();
    return { ...request, message: { ...request.message, text, images } };
  });
}

export async function readImageFile(transport: Transport, path: string, signal?: AbortSignal): Promise<Blob> {
  const response = await expectOK(await transport.send(path, { method: "GET", accept: imageMediaTypes.join(", "), signal }), 200);
  const mediaType = imageMediaTypeSchema.safeParse(response.headers.get("content-type"));
  if (!mediaType.success) {
    await response.body?.cancel().catch(() => undefined);
    throw new RequestFailed("protocolError");
  }
  let bytes: ArrayBuffer;
  try {
    bytes = await response.arrayBuffer();
  } catch (error) {
    throw failureFromError(error);
  }
  return new Blob([bytes], { type: mediaType.data });
}
