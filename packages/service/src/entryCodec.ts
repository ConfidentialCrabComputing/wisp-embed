import { maxCallsPerRound, toolCallSchema, toolResultSchema, turnFailureReasons } from "@wisp-embed/protocol/turn";
import { z } from "zod";
import { contextualUpdateData, entryData, historyStartData, titleData } from "./recordData.js";
import type { Keyring } from "./rootKey.js";
import { openJSON, sealJSON } from "./sealedBox.js";
import type { SessionTokenClaims } from "./sessionTokens.js";

export interface ConversationScope {
  organizationID: string;
  assistantID: string;
  endUserHash: Buffer;
  endUserKey: Buffer;
}

export interface TitleContext extends ConversationScope {
  conversationID: string;
}

export interface EntryContext extends TitleContext {
  sequence: number;
}

const entryPayloadSchema = z.strictObject({
  turnID: z.uuid(),
  content: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("endUserMessage"), text: z.string() }),
    z.strictObject({ kind: z.literal("assistantMessage"), text: z.string() }),
    z.strictObject({ kind: z.literal("turnFailed"), reason: z.enum(turnFailureReasons) }),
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

export function conversationScope(keyring: Keyring, subject: Pick<SessionTokenClaims, "organizationID" | "assistantID" | "endUserID">): ConversationScope {
  const endUserHash = keyring.endUserHash(subject.organizationID, subject.endUserID);
  return { organizationID: subject.organizationID, assistantID: subject.assistantID, endUserHash, endUserKey: keyring.endUserKey(subject.organizationID, endUserHash) };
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
