import { z } from "zod";
import { contextualUpdatesSchema } from "./contextualUpdate.js";
import { maxDocumentsPerMessageCeiling } from "./document.js";
import { maxImagesPerMessageCeiling, messageImageSchema } from "./image.js";
import { jsonObjectSchema, toolOutcomeSchema } from "./toolResult.js";

export const maxMessageBytes = 16 * 1024;

export const maxCallsPerRound = 64;

export const legacyCallsPerRound = 16;

export const maxCallsPerRoundHeader = "x-wisp-max-calls-per-round";

export const maxCallIDLength = 256;

const encoder = new TextEncoder();

const callIDSchema = z.string().min(1).max(maxCallIDLength);

export const toolCallProblems = ["malformedArguments", "unknownTool", "invalidArguments"] as const;

export const maxViolations = 10;

export const maxViolationLength = 300;

export const toolCallSchema = z.object({
  callID: callIDSchema,
  name: z.string().min(1),
  arguments: jsonObjectSchema,
  problem: z.enum(toolCallProblems).optional(),
  violations: z.array(z.string().max(maxViolationLength)).max(maxViolations).optional(),
  timeoutSeconds: z.int().min(1).max(120).optional(),
});

export type ToolCall = z.infer<typeof toolCallSchema>;

export const receivedToolCallSchema = toolCallSchema.extend({
  problem: z.enum(toolCallProblems).optional().catch("invalidArguments"),
});

export const toolResultSchema = z.strictObject({ callID: callIDSchema, outcome: toolOutcomeSchema });

export type ToolResult = z.infer<typeof toolResultSchema>;

export const turnRequestSchema = z
  .strictObject({
    messageID: z.uuid(),
    message: z
      .strictObject({
        text: z
          .string()
          .min(1)
          .refine((text) => encoder.encode(text).byteLength <= maxMessageBytes, { message: "The message is longer than 16 KB" }),
        images: z.array(messageImageSchema).min(1).max(maxImagesPerMessageCeiling).optional(),
        documents: z
          .array(z.uuid())
          .min(1)
          .max(maxDocumentsPerMessageCeiling)
          .refine((ids) => new Set(ids).size === ids.length, { message: "A document is attached once" })
          .optional(),
      })
      .optional(),
    toolResults: z
      .strictObject({
        turnID: z.uuid(),
        results: z.array(toolResultSchema).min(1).max(maxCallsPerRound),
        cancelled: z.literal(true).optional(),
      })
      .optional(),
    contextualUpdates: contextualUpdatesSchema.optional(),
    createsConversation: z.boolean().optional(),
  })
  .refine((request) => (request.message === undefined) !== (request.toolResults === undefined), { message: "A Turn carries either a message or tool results" });

export type TurnRequest = z.infer<typeof turnRequestSchema>;

export const turnFailureReasons = ["modelUnavailable", "modelMismatch", "modelFailed", "turnExpired", "contextTooLong", "knowledgeBaseUnavailable", "cancelled"] as const;

export type TurnFailureReason = (typeof turnFailureReasons)[number];

export const modelFailureDetails = ["stalled", "turnDeadline", "streamBroken", "streamIncomplete", "responseInvalid", "usageMissing", "outputTokenLimit", "tooManyToolCalls", "toolCallsInvalid", "answerTooLong"] as const;

export type ModelFailureDetail = (typeof modelFailureDetails)[number];

export const modelFailureDetailSchema = z.enum(modelFailureDetails).optional().catch(undefined);

/*
 * Drops a failure's detail unless its reason, as sent, is modelFailed, so a
 * detail never reaches a reader with another reason, nor with a reason that
 * a newer service added and that reads as modelFailed.
 */
export function withoutForeignDetail(value: unknown): unknown {
  if (typeof value !== "object" || value === null || !("detail" in value) || ("reason" in value && value.reason === "modelFailed")) {
    return value;
  }
  const { detail: _detail, ...rest } = value;
  return rest;
}

export const streamFailureReasons = [...turnFailureReasons, "conversationDeleted"] as const;

export type StreamFailureReason = (typeof streamFailureReasons)[number];

export const limitScopes = ["organizationMonth", "usageGroupMonth", "endUserDay", "concurrentTurns", "assistantDay", "assistantMonth", "assistantConcurrentTurns", "assistantAttachmentsDay"] as const;

export type LimitScope = (typeof limitScopes)[number];

const sequenced = { seq: z.number().int().positive() };

export const startedTurnSchema = z.object({ turnID: z.string().min(1) });
export type StartedTurn = z.infer<typeof startedTurnSchema>;
const turnStartedSchema = z.object({ ...sequenced, kind: z.literal("turn.started"), ...startedTurnSchema.shape });

const textDeltaSchema = z.object({ ...sequenced, kind: z.literal("text.delta"), text: z.string() });

const milliseconds = z.number().int().min(0);

export const turnTimingsSchema = z.object({
  providerID: z.string().min(1),
  waitMs: milliseconds,
  firstTokenMs: milliseconds.optional(),
  outputTokensPerSecond: z.number().min(0).optional(),
});

export type TurnTimings = z.infer<typeof turnTimingsSchema>;

const timed = { timings: turnTimingsSchema.optional().catch(undefined) };

const turnCompletedSchema = z.object({ ...sequenced, kind: z.literal("turn.completed"), ...timed });

const toolCallEventSchema = z.object({ ...sequenced, kind: z.literal("tool.call"), ...receivedToolCallSchema.shape });

const toolResultsRequiredSchema = z.object({ ...sequenced, kind: z.literal("turn.toolResultsRequired"), ...timed });

const turnFailedSchema = z.object({
  ...sequenced,
  kind: z.literal("turn.failed"),
  failure: z.preprocess(withoutForeignDetail, z.object({ reason: z.enum(streamFailureReasons).catch("modelFailed"), detail: modelFailureDetailSchema })),
});

const turnLimitSchema = z.object({ ...sequenced, kind: z.literal("turn.limit"), scope: z.enum(limitScopes).catch("endUserDay"), retryAt: z.iso.datetime() });

export const turnEventSchema = z.discriminatedUnion("kind", [turnStartedSchema, textDeltaSchema, toolCallEventSchema, turnCompletedSchema, toolResultsRequiredSchema, turnFailedSchema, turnLimitSchema]);

export type TurnEvent = z.infer<typeof turnEventSchema>;

export const sequencedEventSchema = z.object({ ...sequenced, kind: z.string() });

export const knownKinds: readonly string[] = ["turn.started", "text.delta", "tool.call", "turn.completed", "turn.toolResultsRequired", "turn.failed", "turn.limit"];

export function turnPath(assistantID: string, conversationID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/conversations/${encodeURIComponent(conversationID)}/turns`;
}

export function turnCancelPath(assistantID: string, conversationID: string): string {
  return `${turnPath(assistantID, conversationID)}/cancel`;
}

export const turnCancelRequestSchema = z.strictObject({ messageID: z.uuid() });

export type TurnCancelRequest = z.infer<typeof turnCancelRequestSchema>;

export const turnCancelStates = ["cancelled", "finished", "notRunning"] as const;

export const turnCancelResponseSchema = z.object({ state: z.enum(turnCancelStates).catch("finished") });

export type TurnCancelResponse = z.infer<typeof turnCancelResponseSchema>;
