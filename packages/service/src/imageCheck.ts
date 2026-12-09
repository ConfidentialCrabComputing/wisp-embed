import type { MessageImage } from "@usewisp/embed-protocol/image";
import { readImageHeader } from "@usewisp/embed-protocol/imageHeader";
import type { ImageMediaType } from "@usewisp/embed-protocol/imageHeader";
import type { AssistantLimits } from "./assistantDocument.js";
import type { ImageDescription } from "./entryCodec.js";
import type { Issue } from "./http.js";

export interface CheckedImage {
  mediaType: ImageMediaType;
  bytes: Buffer;
  width: number;
  height: number;
}

const base64Alphabet = /^[A-Za-z0-9+/]*={0,2}$/;

export function base64Length(byteLength: number): number {
  return 4 * Math.ceil(byteLength / 3);
}

export function dataURLPrefix(mediaType: string): string {
  return `data:${mediaType};base64,`;
}

export const imageDataBudget = 16_000_000;

export function dataURLBytes(image: Pick<ImageDescription, "mediaType" | "byteLength">): number {
  return dataURLPrefix(image.mediaType).length + base64Length(image.byteLength);
}

export function imagesWithinBudget(imageBytes: number): number {
  return Math.floor(imageDataBudget / dataURLBytes({ mediaType: "image/jpeg", byteLength: imageBytes }));
}

const defectMessages = {
  notAnImage: "The image is not of its declared type",
  truncated: "The image is truncated",
  malformed: "The image is malformed",
};

function decoded(data: string): Buffer | undefined {
  if (data.length % 4 !== 0 || !base64Alphabet.test(data)) {
    return undefined;
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data) {
    return undefined;
  }
  return bytes;
}

function checkedImage(image: MessageImage, imageBytes: number): CheckedImage | string {
  const bytes = decoded(image.data);
  if (!bytes) {
    return "The image is not canonical base64";
  }
  if (bytes.length > imageBytes) {
    return `The image is larger than ${imageBytes} bytes`;
  }
  const header = readImageHeader(bytes);
  if (typeof header === "string") {
    return defectMessages[header];
  }
  if (header.mediaType !== image.mediaType) {
    return defectMessages.notAnImage;
  }
  return { mediaType: header.mediaType, bytes, width: header.width, height: header.height };
}

export function checkedImages(images: MessageImage[], limits: AssistantLimits, readable: boolean): { images: CheckedImage[] } | { issues: Issue[] } {
  if (images.length > 0 && !readable) {
    return { issues: [{ path: "message.images", message: "The Assistant's model does not read images" }] };
  }
  if (images.length > limits.imagesPerMessage) {
    return { issues: [{ path: "message.images", message: `A message carries at most ${limits.imagesPerMessage} images` }] };
  }
  const checked: CheckedImage[] = [];
  for (const [index, image] of images.entries()) {
    const result = checkedImage(image, limits.imageBytes);
    if (typeof result === "string") {
      return { issues: [{ path: `message.images.${index}`, message: result }] };
    }
    checked.push(result);
  }
  const encodedBytes = checked.reduce((sum, image) => sum + dataURLBytes({ mediaType: image.mediaType, byteLength: image.bytes.length }), 0);
  if (encodedBytes > imageDataBudget) {
    return { issues: [{ path: "message.images", message: "The images of a message add up to more than 16 MB once encoded" }] };
  }
  return { images: checked };
}
