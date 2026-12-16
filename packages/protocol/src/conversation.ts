import { z } from "zod";
import { documentDescriptionSchema } from "./document.js";
import { imageReferenceSchema } from "./image.js";
import { modelFailureDetailSchema, receivedToolCallSchema, toolResultSchema, turnFailureReasons, withoutForeignDetail } from "./turn.js";

const conversationSummarySchema = z.object({
  conversationID: z.string().min(1),
  title: z.string().nullable(),
  createdAt: z.string(),
  lastMessageAt: z.string(),
});

export const conversationPageSchema = z.object({
  conversations: z.array(conversationSummarySchema),
  nextCursor: z.string().optional(),
});

export type ConversationPage = z.infer<typeof conversationPageSchema>;

const entryBase = { sequence: z.int().positive(), turnID: z.string().min(1), messageID: z.uuid().optional(), createdAt: z.string() };

export const entrySchema = z.discriminatedUnion("kind", [
  z.object({ ...entryBase, kind: z.literal("endUserMessage"), text: z.string(), images: z.array(imageReferenceSchema).min(1).optional(), documents: z.array(documentDescriptionSchema).min(1).optional() }),
  z.object({ ...entryBase, kind: z.literal("assistantMessage"), text: z.string() }),
  z.object({ ...entryBase, kind: z.literal("turnFailed"), reason: z.enum(turnFailureReasons).catch("modelFailed"), detail: modelFailureDetailSchema, partialText: z.string().min(1).optional() }),
  z.object({ ...entryBase, kind: z.literal("toolCalls"), text: z.string(), calls: z.array(receivedToolCallSchema).min(1), outstanding: z.boolean() }),
  z.object({ ...entryBase, kind: z.literal("toolResults"), results: z.array(toolResultSchema).min(1) }),
]);

export type Entry = z.infer<typeof entrySchema>;

const entryKinds: readonly unknown[] = entrySchema.options.map((option) => option.shape.kind.value);

/*
 * The service only ever adds values. A client maps an unknown failure reason to "modelFailed",
 * an unknown tool-call problem to "invalidArguments" and an unknown limit scope to "endUserDay",
 * and drops unknown media types and entry kinds, and a failure detail whose reason is not modelFailed. A new entry kind must be one that an older SDK
 * can ignore without misreading the Conversation.
 */
function knownEntries(value: unknown): unknown {
  if (!Array.isArray(value)) {
    return value;
  }
  return value.filter((item) => typeof item !== "object" || item === null || !("kind" in item) || entryKinds.includes(item.kind)).map(withoutForeignDetail);
}

export const conversationRecordSchema = z.object({
  conversationID: z.string().min(1),
  title: z.string().nullable(),
  createdAt: z.string(),
  lastMessageAt: z.string().nullable(),
  runningMessageID: z.uuid().nullable(),
  entries: z.preprocess(knownEntries, z.array(entrySchema)),
});

export type ConversationRecord = z.infer<typeof conversationRecordSchema>;

export function conversationsPath(assistantID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/conversations`;
}

export function conversationPath(assistantID: string, conversationID: string): string {
  return `${conversationsPath(assistantID)}/${encodeURIComponent(conversationID)}`;
}
