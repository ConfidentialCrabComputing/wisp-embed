import { z } from "zod";

export const maxToolResultBytes = 32 * 1024;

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
 * escaping fits beside the status and the cut note in 32 KB of UTF-8.
 */
function cut(status: ToolOutcome["status"], field: "result" | "message", text: string): string {
  const envelope = (kept: string) => JSON.stringify({ status, [field]: kept, note: toolResultCutNote });
  let budget = maxToolResultBytes - byteLength(envelope(""));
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
 * Serializes a tool outcome as the JSON the model reads, at most 32 KB of
 * UTF-8. A longer one keeps a prefix of its serialized result, or of its
 * message, as a string, with the note asking for a narrower query. Its own
 * output serializes back unchanged.
 */
export function serializeToolOutcome(outcome: ToolOutcome): string {
  const whole = JSON.stringify(outcome);
  if (byteLength(whole) <= maxToolResultBytes) {
    return whole;
  }
  if (outcome.status === "ok") {
    return cut("ok", "result", JSON.stringify(outcome.result));
  }
  return cut(outcome.status, "message", outcome.message);
}

export function boundedToolOutcome(outcome: ToolOutcome): ToolOutcome {
  return toolOutcomeSchema.parse(JSON.parse(serializeToolOutcome(outcome)));
}
