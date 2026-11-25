import { z } from "zod";

export const maxContextualUpdateBytes = 4096;

export const maxContextualUpdatesPerRequest = 10;

export const maxContextualUpdatesJSONBytes = maxContextualUpdatesPerRequest * (6 * maxContextualUpdateBytes + 3) + 64;

const encoder = new TextEncoder();

export function fitsContextualUpdate(text: string): boolean {
  return encoder.encode(text).byteLength <= maxContextualUpdateBytes;
}

export const contextualUpdatesSchema = z
  .array(z.string().min(1).refine(fitsContextualUpdate, { message: "A Contextual Update is longer than 4 KB" }))
  .min(1)
  .max(maxContextualUpdatesPerRequest);

export const contextualUpdatesRequestSchema = z.strictObject({ contextualUpdates: contextualUpdatesSchema });

export function contextualUpdatesPath(assistantID: string, conversationID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/conversations/${encodeURIComponent(conversationID)}/contextual-updates`;
}
