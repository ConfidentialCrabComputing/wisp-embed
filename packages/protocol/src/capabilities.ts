import { z } from "zod";
import { imageMediaTypeSchema } from "./image.js";
import { realtimeLanguagesSchema } from "./realtimeDictation.js";

export const capabilitiesSchema = z.object({
  maxMessageBytes: z.int().positive(),
  images: z.object({
    readable: z.boolean(),
    mediaTypes: z.array(z.string()).transform((types) => types.flatMap((type) => imageMediaTypeSchema.safeParse(type).data ?? [])),
    maxImageBytes: z.int().nonnegative(),
    maxImagesPerMessage: z.int().nonnegative(),
  }),
  documents: z
    .object({
      mediaTypes: z.array(z.string()),
      maxDocumentBytes: z.int().nonnegative(),
      maxDocumentsPerMessage: z.int().nonnegative(),
      maxConcurrentReads: z.int().positive().optional(),
    })
    .optional(),
  maxAttachmentBytesPerDay: z.int().positive().optional(),
  maxDictationSecondsPerDay: z.int().positive().optional(),
  dictation: z.boolean(),
  realtimeDictation: z.boolean().optional(),
  realtimeLanguages: realtimeLanguagesSchema.optional(),
  cancellation: z.boolean().optional(),
});

export type Capabilities = z.infer<typeof capabilitiesSchema>;

export function capabilitiesPath(assistantID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/capabilities`;
}
