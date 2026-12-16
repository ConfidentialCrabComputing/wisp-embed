import { z } from "zod";

export const maxToolResultBytes = 32 * 1024;

export const maxRoundResultBytes = 512 * 1024;

export const maxJSONDepth = 64;

export const toolResultCutNote = "This result was longer than 32 KB and was cut. Ask for a narrower query.";

const note = z.literal(toolResultCutNote).optional();

function nestingDepth(value: unknown): number {
  let deepest = 0;
  const pending: [unknown, number][] = [[value, 1]];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [current, depth] = next;
    if (typeof current === "object" && current !== null && deepest <= maxJSONDepth) {
      deepest = Math.max(deepest, depth);
      for (const child of Object.values(current)) {
        pending.push([child, depth + 1]);
      }
    }
  }
  return deepest;
}

const shallowEnough = z.unknown().refine((value) => nestingDepth(value) <= maxJSONDepth, { message: "The value is nested more than 64 levels deep" });

export const jsonValueSchema = shallowEnough.pipe(z.json());

export const jsonObjectSchema = shallowEnough.pipe(z.record(z.string(), z.json()));

export const uncertainStatuses = ["cancelled", "timed_out", "interrupted"] as const;

export type UncertainStatus = (typeof uncertainStatuses)[number];

export const toolOutcomeSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), result: jsonValueSchema, note }),
  z.strictObject({ status: z.literal("error"), message: z.string(), note }),
  z.strictObject({ status: z.literal("declined"), message: z.string(), note }),
  z.strictObject({ status: z.enum(uncertainStatuses), message: z.string(), note }),
]);

export type ToolOutcome = z.infer<typeof toolOutcomeSchema>;

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

/*
 * Keeps the longest prefix of text, whole code points only, whose JSON
 * escaping fits beside the status and the cut note in maxBytes of UTF-8.
 */
function cut(status: ToolOutcome["status"], field: "result" | "message", text: string, maxBytes: number): string {
  const envelope = (kept: string) => JSON.stringify({ status, [field]: kept, note: toolResultCutNote });
  let budget = maxBytes - byteLength(envelope(""));
  let end = 0;
  for (const character of text) {
    const size = byteLength(JSON.stringify(character)) - 2;
    if (size > budget) {
      break;
    }
    budget -= size;
    end += character.length;
  }
  return envelope(text.slice(0, end));
}

/*
 * Answers the cut note the model reads for a result cut at maxBytes. At 32 KB
 * it is the stored note, toolResultCutNote.
 */
export function cutNote(maxBytes: number): string {
  return `This result was longer than ${Math.floor(maxBytes / 1024)} KB and was cut. Ask for a narrower query.`;
}

/*
 * Answers the share of one result in a round of callCount calls: 32 KB, or
 * 512 KB divided by the calls when the round has more than 16, so that the
 * results of one round never pass 512 KB.
 */
export function resultBytesPerCall(callCount: number): number {
  return Math.min(maxToolResultBytes, Math.floor(maxRoundResultBytes / Math.max(1, callCount)));
}

/*
 * Serializes a tool outcome as the JSON the model reads, at most maxBytes
 * (32 KB by default) of UTF-8. A longer one keeps a prefix of its serialized
 * result, or of its message, as a string, with the note asking for a
 * narrower query. Its own output serializes back unchanged.
 */
export function serializeToolOutcome(outcome: ToolOutcome, maxBytes = maxToolResultBytes): string {
  const whole = JSON.stringify(outcome);
  if (byteLength(whole) <= maxBytes) {
    return whole;
  }
  if (outcome.status === "ok") {
    return cut("ok", "result", JSON.stringify(outcome.result), maxBytes);
  }
  return cut(outcome.status, "message", outcome.message, maxBytes);
}

export function boundedToolOutcome(outcome: ToolOutcome, maxBytes = maxToolResultBytes): ToolOutcome {
  return toolOutcomeSchema.parse(JSON.parse(serializeToolOutcome(outcome, maxBytes)));
}
