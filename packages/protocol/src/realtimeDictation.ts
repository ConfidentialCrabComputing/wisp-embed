import { z } from "zod";
import { maxMessageBytes } from "./turn.js";

export const chunkMs = 200;

export const chunkBytes = 6_400;

export const minRoomBytes = 2 * 1024;

export const textMarginBytes = 1024;

export const maxChunksAhead = 32;

const primarySubtag = /^[a-z]{2,3}$/;

export function realtimeLanguageOf(tag: string): string | undefined {
  const [primary = ""] = tag.replaceAll("_", "-").toLowerCase().split("-", 1);
  if (!primarySubtag.test(primary)) {
    return undefined;
  }
  return primary;
}

export const realtimeLanguages: readonly string[] = ["en", "ru", "de", "fr", "es", "ja"];

export const realtimeLanguagesSchema = z.array(z.string()).transform((languages) => languages.filter((language) => primarySubtag.test(language)));

export const realtimeStartSchema = z.strictObject({
  language: z.string().min(1).max(64),
  roomBytes: z.int().min(minRoomBytes).max(maxMessageBytes),
});

export type RealtimeStart = z.infer<typeof realtimeStartSchema>;

export const realtimeAcceptanceSchema = z.object({ acceptanceID: z.uuid() });

export type RealtimeAcceptance = z.infer<typeof realtimeAcceptanceSchema>;

export const realtimeStopSchema = z.strictObject({ lastIndex: z.int().min(0) });

export type RealtimeStop = z.infer<typeof realtimeStopSchema>;

export const realtimeRefusals = [
  "dictationOff",
  "realtimeOff",
  "languageNotRealtime",
  "dictationInProgress",
  "dictationEnded",
  "dictationNotFound",
  "dictationExpired",
  "acceptanceMismatch",
  "invalidChunk",
  "invalidStop",
  "tooManyStarts",
  "realtimeFull",
  "dictationUnavailable",
  "dictationBudgetExhausted",
  "organizationNotLinked",
  "organizationUnavailable",
] as const;

export type RealtimeRefusal = (typeof realtimeRefusals)[number];

export const realtimeRefusalSchema = z.object({ error: z.enum(realtimeRefusals) });

export const realtimeFailureReasons = [
  "providerFailed",
  "proxyDistrusted",
  "invalidChunk",
  "chunkTooFarAhead",
  "noAudio",
  "noChunk",
  "gapNotFilled",
  "heldAudioFull",
  "forwardingStalled",
  "noStop",
  "invalidStop",
  "ledgerFailed",
  "shuttingDown",
  "assistantChanged",
] as const;

export type RealtimeFailureReason = (typeof realtimeFailureReasons)[number];

const eventIDSchema = z.int().positive();

export const realtimeEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("partial"), eventID: eventIDSchema, offset: z.int().min(0), text: z.string() }),
  z.object({ type: z.literal("idle"), eventID: eventIDSchema }),
  z.object({ type: z.literal("limit"), eventID: eventIDSchema, retryAt: z.string().optional() }),
  z.object({ type: z.literal("commit"), eventID: eventIDSchema }),
  z.object({ type: z.literal("final"), eventID: eventIDSchema, text: z.string(), confirmed: z.boolean() }),
  z.object({ type: z.literal("failed"), eventID: eventIDSchema, reason: z.enum(realtimeFailureReasons) }),
]);

export type RealtimeEvent = z.infer<typeof realtimeEventSchema>;

export function realtimeDictationPath(assistantID: string, dictationID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/realtime-dictations/${encodeURIComponent(dictationID)}`;
}

function acceptancePath(assistantID: string, dictationID: string, acceptanceID: string): string {
  return `${realtimeDictationPath(assistantID, dictationID)}/acceptances/${encodeURIComponent(acceptanceID)}`;
}

export function realtimeChunkPath(assistantID: string, dictationID: string, acceptanceID: string, index: number): string {
  return `${acceptancePath(assistantID, dictationID, acceptanceID)}/chunks/${index}`;
}

export function realtimeStopPath(assistantID: string, dictationID: string, acceptanceID: string): string {
  return `${acceptancePath(assistantID, dictationID, acceptanceID)}/stop`;
}

export function realtimeEventsPath(assistantID: string, dictationID: string, acceptanceID: string, after: number): string {
  return `${acceptancePath(assistantID, dictationID, acceptanceID)}/events?after=${after}`;
}
