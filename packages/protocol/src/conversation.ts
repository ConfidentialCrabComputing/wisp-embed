import { z } from "zod";
import { contextualUpdatesSchema } from "./contextualUpdate.js";
import { imageReferenceSchema } from "./image.js";
import { openTurnSchema, toolCallSchema, toolResultSchema, turnFailureReasons } from "./turn.js";

export const createConversationRequestSchema = z.strictObject({ contextualUpdates: contextualUpdatesSchema.optional() });

export const createdConversationSchema = z.object({ conversationID: z.string().min(1), createdAt: z.string() });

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

const entryBase = { sequence: z.int().positive(), turnID: z.string().min(1), createdAt: z.string() };

export const entrySchema = z.discriminatedUnion("kind", [
  z.object({ ...entryBase, kind: z.literal("endUserMessage"), text: z.string(), images: z.array(imageReferenceSchema).min(1).optional() }),
  z.object({ ...entryBase, kind: z.literal("assistantMessage"), text: z.string() }),
  z.object({ ...entryBase, kind: z.literal("turnFailed"), reason: z.enum(turnFailureReasons) }),
  z.object({ ...entryBase, kind: z.literal("toolCalls"), text: z.string(), calls: z.array(toolCallSchema).min(1), outstanding: z.boolean() }),
  z.object({ ...entryBase, kind: z.literal("toolResults"), results: z.array(toolResultSchema).min(1) }),
]);

export type Entry = z.infer<typeof entrySchema>;

export const conversationRecordSchema = z.object({
  conversationID: z.string().min(1),
  title: z.string().nullable(),
  createdAt: z.string(),
  lastMessageAt: z.string().nullable(),
  openTurn: openTurnSchema.nullable(),
  entries: z.array(entrySchema),
});

export type ConversationRecord = z.infer<typeof conversationRecordSchema>;

export function conversationsPath(assistantID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/conversations`;
}

export function conversationPath(assistantID: string, conversationID: string): string {
  return `${conversationsPath(assistantID)}/${encodeURIComponent(conversationID)}`;
}
