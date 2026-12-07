import { z } from "zod";
import { documentMediaTypes } from "./documentKind.js";

export const maxDocumentBytesCeiling = 25 * 1024 * 1024;

export const maxDocumentsPerMessageCeiling = 10;

export const maxDocumentNameBytes = 255;

export const documentNameHeader = "x-document-name";

export const documentMediaTypeSchema = z.enum(documentMediaTypes);

export const documentDescriptionSchema = z.object({
  documentID: z.uuid(),
  name: z.string().min(1),
  mediaType: documentMediaTypeSchema,
  byteLength: z.int().positive(),
  pageCount: z.int().nonnegative().optional(),
  characters: z.int().nonnegative(),
  readable: z.boolean(),
});

export type DocumentDescription = z.infer<typeof documentDescriptionSchema>;

const encoder = new TextEncoder();
function isControl(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/*
 * The name a document is stored and shown under, from the name its uploader
 * gave: control characters and line breaks removed, spaces at the ends
 * trimmed. Answers undefined for a name that is empty once cleaned, holds a
 * NUL or a lone surrogate, or is longer than 255 bytes of UTF-8.
 */
export function cleanDocumentName(name: string): string | undefined {
  if (name.includes("\u0000") || loneSurrogate.test(name)) {
    return undefined;
  }
  const cleaned = [...name]
    .filter((character) => !isControl(character))
    .join("")
    .trim();
  if (cleaned === "" || encoder.encode(cleaned).byteLength > maxDocumentNameBytes) {
    return undefined;
  }
  return cleaned;
}

export function documentPath(assistantID: string, conversationID: string, documentID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/conversations/${encodeURIComponent(conversationID)}/documents/${encodeURIComponent(documentID)}`;
}
