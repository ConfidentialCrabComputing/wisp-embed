import { jsonObjectSchema } from "@wisp-embed/protocol/toolResult";
import { maxCallIDLength, maxCallsPerRound } from "@wisp-embed/protocol/turn";
import type { ToolCall } from "@wisp-embed/protocol/turn";
import { z } from "zod";
import { argumentsCheck } from "./jsonSchema.js";
import type { ArgumentsCheck } from "./jsonSchema.js";
import { TurnFailure } from "./turnFailure.js";

export const toolCallDeltaSchema = z.looseObject({
  index: z.int().min(0),
  id: z.string().nullish(),
  type: z.string().nullish(),
  function: z.looseObject({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
});

type ToolCallDelta = z.output<typeof toolCallDeltaSchema>;

interface DraftCall {
  callID: string;
  name: string;
  argumentsText: string;
}

interface CallDrafts {
  add: (deltas: ToolCallDelta[]) => number;
  count: () => number;
  finish: (parametersByName: ReadonlyMap<string, object>) => ToolCall[];
}

const invalidRound = () => new TurnFailure("modelFailed", "toolCallsInvalid");

function argumentsOf(text: string): ToolCall["arguments"] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text || "{}");
  } catch {
    return undefined;
  }
  return jsonObjectSchema.safeParse(parsed).data;
}

function finishCall(draft: DraftCall, defined: boolean, check: ArgumentsCheck | undefined): ToolCall {
  const parsed = argumentsOf(draft.argumentsText);
  const call: ToolCall = { callID: draft.callID, name: draft.name, arguments: parsed ?? {} };
  if (!defined) {
    call.problem = "unknownTool";
    return call;
  }
  if (!parsed) {
    call.problem = "malformedArguments";
    return call;
  }
  const violations = check?.(parsed);
  if (!violations || violations.length > 0) {
    call.problem = "invalidArguments";
    call.violations = violations ?? [];
  }
  return call;
}

/*
 * Assembles the tool calls of one streamed answer as the chat evaluation does:
 * fragments of each index's id, name and arguments are joined in order. A
 * round is refused whole when it has more than 16 calls, a call with an empty
 * or overlong id, an empty name or another type than "function", or two calls
 * with one id. A call that names no tool of the Assistant, whose arguments
 * are not a JSON object of at most 64 levels, or whose arguments break its
 * tool's parameters schema (with the violations found; each tool's schema is
 * compiled once per round), is kept with its problem, so its handler never
 * runs; malformed arguments become empty ones.
 */
export function createCallDrafts(): CallDrafts {
  const drafts = new Map<number, DraftCall>();
  return {
    add: (deltas) => {
      let added = 0;
      for (const delta of deltas) {
        if (delta.index >= maxCallsPerRound || (delta.type ?? "function") !== "function") {
          throw invalidRound();
        }
        const draft = drafts.get(delta.index) ?? { callID: "", name: "", argumentsText: "" };
        const callID = delta.id ?? "";
        const name = delta.function?.name ?? "";
        const argumentsText = delta.function?.arguments ?? "";
        added += Buffer.byteLength(callID + name + argumentsText, "utf8");
        drafts.set(delta.index, { callID: draft.callID + callID, name: draft.name + name, argumentsText: draft.argumentsText + argumentsText });
      }
      return added;
    },
    count: () => drafts.size,
    finish: (parametersByName) => {
      const ordered = [...drafts.entries()].sort(([left], [right]) => left - right).map(([, draft]) => draft);
      const callIDs = new Set(ordered.map((draft) => draft.callID));
      if (callIDs.size !== ordered.length || ordered.some((draft) => !draft.callID || draft.callID.length > maxCallIDLength || !draft.name)) {
        throw invalidRound();
      }
      const checks = new Map<string, ArgumentsCheck | undefined>();
      for (const draft of ordered) {
        const parameters = parametersByName.get(draft.name);
        if (parameters && !checks.has(draft.name)) {
          checks.set(draft.name, argumentsCheck(parameters));
        }
      }
      return ordered.map((draft) => finishCall(draft, parametersByName.has(draft.name), checks.get(draft.name)));
    },
  };
}
