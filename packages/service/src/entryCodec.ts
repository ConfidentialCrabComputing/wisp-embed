import { documentDescriptionSchema, documentMediaTypeSchema, maxDocumentsPerMessageCeiling } from "@usewisp/embed-protocol/document";
import { imageMediaTypeSchema, maxImagesPerMessageCeiling } from "@usewisp/embed-protocol/image";
import type { ImageMediaType } from "@usewisp/embed-protocol/imageHeader";
import { maxCallsPerRound, modelFailureDetailSchema, toolCallSchema, toolResultSchema, turnFailureReasons } from "@usewisp/embed-protocol/turn";
import { z } from "zod";
import { contextualUpdateData, entryData, historyStartData, imageData, titleData } from "./recordData.js";
import type { Keyring } from "./rootKey.js";
import { holderHash, lengthPrefixed } from "./rootKey.js";
import { open, openJSON, seal, sealJSON, StoredDataIntegrityError } from "./sealedBox.js";
import type { SessionTokenClaims } from "./sessionTokens.js";

export const storedDocumentDescriptionSchema = z.strictObject({ ...documentDescriptionSchema.shape, mediaType: documentMediaTypeSchema });

export interface ConversationScope {
  organizationID: string;
  assistantID: string;
  endUserHash: Buffer;
  endUserKey: Buffer;
  browserKeyDigest: Buffer | null;
  holderHash: Buffer;
}

export interface TitleContext extends ConversationScope {
  conversationID: string;
}

export interface EntryContext extends TitleContext {
  sequence: number;
}

export interface ImageContext extends EntryContext {
  position: number;
}

export interface StoredImage {
  mediaType: ImageMediaType;
  bytes: Buffer;
}

const imageDescriptionSchema = z.strictObject({ mediaType: imageMediaTypeSchema, byteLength: z.int().positive(), width: z.int().positive(), height: z.int().positive() });

export type ImageDescription = z.output<typeof imageDescriptionSchema>;

const entryPayloadSchema = z.strictObject({
  turnID: z.uuid(),
  messageID: z.uuid().optional(),
  content: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("endUserMessage"),
      text: z.string(),
      images: z.array(imageDescriptionSchema).min(1).max(maxImagesPerMessageCeiling).optional(),
      documents: z.array(storedDocumentDescriptionSchema).min(1).max(maxDocumentsPerMessageCeiling).optional(),
    }),
    z.strictObject({ kind: z.literal("assistantMessage"), text: z.string() }),
    z.strictObject({ kind: z.literal("turnFailed"), reason: z.enum(turnFailureReasons), detail: modelFailureDetailSchema, partialText: z.string().min(1).optional() }),
    z.strictObject({ kind: z.literal("toolCalls"), text: z.string(), calls: z.array(z.strictObject(toolCallSchema.shape)).min(1).max(maxCallsPerRound) }),
    z.strictObject({ kind: z.literal("toolResults"), results: z.array(toolResultSchema).min(1).max(maxCallsPerRound) }),
  ]),
});

const titlePayloadSchema = z.strictObject({ state: z.enum(["untitled", "provisional", "generated"]), title: z.string() });

const contextualUpdatePayloadSchema = z.strictObject({ text: z.string() });

const historyStartPayloadSchema = z.strictObject({ sequence: z.int().positive() });

type EntryPayload = z.output<typeof entryPayloadSchema>;

export type EntryContent = EntryPayload["content"];

type TitlePayload = z.output<typeof titlePayloadSchema>;

export function describedImages(content: EntryContent): ImageDescription[] {
  if (content.kind !== "endUserMessage") {
    return [];
  }
  return content.images ?? [];
}

/*
 * The scope of an End User's Conversations. With the public key of the
 * Browser Key that a browserKey Assistant's request proved, the scope holds
 * only the Conversations that key created; usage, limits and erasure still
 * count by End User through endUserHash.
 */
export function conversationScope(keyring: Keyring, subject: Pick<SessionTokenClaims, "organizationID" | "assistantID" | "endUserID">, browserKey?: string): ConversationScope {
  const endUserHash = keyring.endUserHash(subject.organizationID, subject.endUserID);
  let browserKeyDigest: Buffer | null = null;
  if (browserKey !== undefined) {
    browserKeyDigest = keyring.browserKeyDigest(subject.organizationID, subject.assistantID, endUserHash, browserKey);
  }
  return { organizationID: subject.organizationID, assistantID: subject.assistantID, endUserHash, endUserKey: keyring.endUserKey(subject.organizationID, endUserHash), browserKeyDigest, holderHash: holderHash(endUserHash, browserKeyDigest) };
}

export function sealEntry(context: EntryContext, entry: EntryPayload): Buffer {
  return sealJSON(context.endUserKey, entry, entryData(context));
}

export function openEntry(context: EntryContext, sealed: Buffer): EntryPayload {
  return openJSON(context.endUserKey, sealed, entryData(context), entryPayloadSchema);
}

export function sealTitle(context: TitleContext, title: TitlePayload): Buffer {
  return sealJSON(context.endUserKey, title, titleData(context));
}

export function openTitle(context: TitleContext, sealed: Buffer): TitlePayload {
  return openJSON(context.endUserKey, sealed, titleData(context), titlePayloadSchema);
}

export function sealContextualUpdate(context: EntryContext, text: string): Buffer {
  return sealJSON(context.endUserKey, { text }, contextualUpdateData(context));
}

export function openContextualUpdate(context: EntryContext, sealed: Buffer): string {
  return openJSON(context.endUserKey, sealed, contextualUpdateData(context), contextualUpdatePayloadSchema).text;
}

export function sealHistoryStart(context: TitleContext, sequence: number): Buffer {
  return sealJSON(context.endUserKey, { sequence }, historyStartData(context));
}

export function openHistoryStart(context: TitleContext, sealed: Buffer): number {
  return openJSON(context.endUserKey, sealed, historyStartData(context), historyStartPayloadSchema).sequence;
}

function lengthPrefixedFields(plaintext: Buffer): Buffer[] {
  const fields: Buffer[] = [];
  let offset = 0;
  while (offset < plaintext.length) {
    if (offset + 4 > plaintext.length) {
      throw new StoredDataIntegrityError();
    }
    const end = offset + 4 + plaintext.readUInt32BE(offset);
    if (end > plaintext.length) {
      throw new StoredDataIntegrityError();
    }
    fields.push(plaintext.subarray(offset + 4, end));
    offset = end;
  }
  return fields;
}

export function sealImage(context: ImageContext, image: StoredImage): Buffer {
  return seal(context.endUserKey, lengthPrefixed([image.mediaType, image.bytes]), imageData(context));
}

export function openImage(context: ImageContext, sealed: Buffer): StoredImage {
  const [mediaType, bytes, ...rest] = lengthPrefixedFields(open(context.endUserKey, sealed, imageData(context)));
  const parsed = imageMediaTypeSchema.safeParse(mediaType?.toString("latin1"));
  if (!parsed.success || !bytes || rest.length > 0) {
    throw new StoredDataIntegrityError();
  }
  return { mediaType: parsed.data, bytes };
}
