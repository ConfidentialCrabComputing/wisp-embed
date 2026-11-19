import { z } from "zod";
import { imageMediaTypes } from "./imageHeader.js";

export const maxImageBytesCeiling = 10 * 1024 * 1024;

export const maxImagesPerMessageCeiling = 20;

export const imageMediaTypeSchema = z.enum(imageMediaTypes);

export const messageImageSchema = z.strictObject({ mediaType: imageMediaTypeSchema, data: z.string().min(1) });

export type MessageImage = z.infer<typeof messageImageSchema>;

export const imageReferenceSchema = z.object({ mediaType: imageMediaTypeSchema, byteLength: z.int().positive() });

export function imagePath(assistantID: string, conversationID: string, sequence: number, position: number): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/conversations/${encodeURIComponent(conversationID)}/images/${sequence}/${position}`;
}
