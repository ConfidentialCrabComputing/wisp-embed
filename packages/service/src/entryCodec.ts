import { turnFailureReasons } from "@wisp-embed/protocol/turn";
import type { TurnFailureReason } from "@wisp-embed/protocol/turn";
import { z } from "zod";

export interface ConversationScope {
  organizationID: string;
  assistantID: string;
  endUserID: string;
}

export interface TitleContext extends ConversationScope {
  conversationID: string;
}

export interface EntryContext extends TitleContext {
  sequence: number;
}

export type EntryContent = { kind: "endUserMessage"; text: string } | { kind: "assistantMessage"; text: string } | { kind: "turnFailed"; reason: TurnFailureReason };

const contentSchemas = {
  endUserMessage: z.strictObject({ text: z.string() }),
  assistantMessage: z.strictObject({ text: z.string() }),
  turnFailed: z.strictObject({ reason: z.enum(turnFailureReasons) }),
};

export function encodeEntry(_context: EntryContext, entry: EntryContent): { kind: EntryContent["kind"]; content: Buffer } {
  const { kind, ...body } = entry;
  return { kind, content: Buffer.from(JSON.stringify(body), "utf8") };
}

export function decodeEntry(_context: EntryContext, kind: string, content: Buffer): EntryContent {
  const body: unknown = JSON.parse(content.toString("utf8"));
  if (kind === "endUserMessage" || kind === "assistantMessage") {
    return { kind, text: contentSchemas[kind].parse(body).text };
  }
  return { kind: "turnFailed", reason: contentSchemas.turnFailed.parse(body).reason };
}

export function encodeTitle(_context: TitleContext, title: string): Buffer {
  return Buffer.from(title, "utf8");
}

export function decodeTitle(_context: TitleContext, title: Buffer): string {
  return title.toString("utf8");
}
