import { z } from "zod";

export const minClipMs = 500;

export const maxClipSeconds = 120;

export const autoStopMs = 119_000;

export const maxClipBytes = 4 * 1024 * 1024;

export const clipMediaTypes = ["audio/webm", "audio/mp4"] as const;

export type ClipMediaType = (typeof clipMediaTypes)[number];

export const dictationRefusals = ["dictationOff", "invalidClip", "clipTooLong", "dictationInProgress", "busy", "dictationUnavailable", "dictationBudgetExhausted", "dictationExceedsAssistantBudget", "organizationNotLinked", "organizationUnavailable"] as const;

export type DictationRefusal = (typeof dictationRefusals)[number];

export const dictationRefusalSchema = z.object({ error: z.enum(dictationRefusals) });

export const dictationAnswerSchema = z.object({ text: z.string() });

export type DictationAnswer = z.infer<typeof dictationAnswerSchema>;

const maxRetrySeconds = 24 * 60 * 60;

const httpDate = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

export function dictationRetrySeconds(header: string | null, arrivedAt: number): number | undefined {
  const value = (header ?? "").trim();
  let seconds = Number.NaN;
  if (/^\d+$/.test(value)) {
    seconds = Number(value);
  } else if (httpDate.test(value)) {
    seconds = Math.max(0, Math.ceil((Date.parse(value) - arrivedAt) / 1000));
  }
  if (!Number.isSafeInteger(seconds) || seconds > maxRetrySeconds) {
    return undefined;
  }
  return seconds;
}

export function dictationPath(assistantID: string, replaces?: string): string {
  const path = `/v1/assistants/${encodeURIComponent(assistantID)}/dictations`;
  if (replaces === undefined) {
    return path;
  }
  return `${path}?replaces=${encodeURIComponent(replaces)}`;
}

const statedRetrySchema = z.object({ retryAt: z.string() });

export function budgetRetryAt(body: unknown, header: string | null, arrivedAt: number): string | undefined {
  const stated = Date.parse(statedRetrySchema.safeParse(body).data?.retryAt ?? "");
  if (!Number.isNaN(stated)) {
    return new Date(stated).toISOString();
  }
  const seconds = dictationRetrySeconds(header, arrivedAt);
  if (seconds === undefined) {
    return undefined;
  }
  return new Date(arrivedAt + seconds * 1000).toISOString();
}
