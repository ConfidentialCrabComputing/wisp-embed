import { z } from "zod";
import { imageMediaTypeSchema } from "./image.js";

export const capabilitiesSchema = z.object({
  maxMessageBytes: z.int().positive(),
  images: z.object({
    readable: z.boolean(),
    mediaTypes: z.array(z.string()).transform((types) => types.flatMap((type) => imageMediaTypeSchema.safeParse(type).data ?? [])),
    maxImageBytes: z.int().nonnegative(),
    maxImagesPerMessage: z.int().nonnegative(),
  }),
  dictation: z.boolean(),
});

export type Capabilities = z.infer<typeof capabilitiesSchema>;

export function capabilitiesPath(assistantID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/capabilities`;
}
