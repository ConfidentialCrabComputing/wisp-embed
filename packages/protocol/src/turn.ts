import { z } from "zod";

export const maxMessageBytes = 16 * 1024;

const encoder = new TextEncoder();

export const turnRequestSchema = z.strictObject({
  message: z.strictObject({
    text: z
      .string()
      .min(1)
      .refine((text) => encoder.encode(text).byteLength <= maxMessageBytes, { message: "The message is longer than 16 KB" }),
  }),
});

export const turnFailureReasons = ["modelUnavailable", "modelMismatch", "modelFailed", "turnExpired"] as const;

export type TurnFailureReason = (typeof turnFailureReasons)[number];

const sequenced = { seq: z.number().int().positive() };

export const openTurnSchema = z.object({ turnID: z.string().min(1), expiresAt: z.iso.datetime() });
export type OpenTurn = z.infer<typeof openTurnSchema>;
const turnStartedSchema = z.object({ ...sequenced, kind: z.literal("turn.started"), ...openTurnSchema.shape });

const textDeltaSchema = z.object({ ...sequenced, kind: z.literal("text.delta"), text: z.string() });

const turnCompletedSchema = z.object({ ...sequenced, kind: z.literal("turn.completed") });

const turnFailedSchema = z.object({
  ...sequenced,
  kind: z.literal("turn.failed"),
  failure: z.object({ reason: z.enum(turnFailureReasons) }),
});

export const turnEventSchema = z.discriminatedUnion("kind", [turnStartedSchema, textDeltaSchema, turnCompletedSchema, turnFailedSchema]);

export type TurnEvent = z.infer<typeof turnEventSchema>;

export const sequencedEventSchema = z.object({ ...sequenced, kind: z.string() });

export const knownKinds: readonly string[] = ["turn.started", "text.delta", "turn.completed", "turn.failed"];

export function turnPath(assistantID: string, conversationID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/conversations/${encodeURIComponent(conversationID)}/turns`;
}
