import { boundedToolOutcome, jsonValueSchema } from "@wisp-embed/protocol/toolResult";
import type { ToolOutcome } from "@wisp-embed/protocol/toolResult";
import type { ToolCall, ToolResult } from "@wisp-embed/protocol/turn";

export type ToolHandler = (args: ToolCall["arguments"], context: { signal: AbortSignal }) => unknown;

const problemMessages: Record<NonNullable<ToolCall["problem"]>, string> = {
  malformedArguments: "The tool was not run: its arguments were not a JSON object.",
  unknownTool: "The tool was not run: no tool of this name is defined.",
  invalidArguments: "The tool was not run: its arguments do not match its parameters.",
};

function problemMessage(problem: NonNullable<ToolCall["problem"]>, violations: string[] = []): string {
  if (violations.length > 0) {
    return `${problemMessages[problem]} ${violations.join("; ")}.`;
  }
  return problemMessages[problem];
}

function failed(message: string): ToolOutcome {
  return { status: "error", message };
}

function messageOf(thrown: unknown): string {
  if (thrown instanceof Error) {
    return thrown.message;
  }
  if (typeof thrown === "string") {
    return thrown;
  }
  return "The tool failed.";
}

function succeeded(value: unknown): ToolOutcome {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return failed("The tool's result could not be serialized as JSON.");
  }
  const result = jsonValueSchema.safeParse(JSON.parse(serialized ?? "null"));
  if (!result.success) {
    return failed("The tool's result is nested more than 64 levels deep.");
  }
  return { status: "ok", result: result.data };
}

async function outcomeOf(call: ToolCall, handlers: ReadonlyMap<string, ToolHandler>, signal: AbortSignal): Promise<ToolOutcome> {
  if (call.problem) {
    return failed(problemMessage(call.problem, call.violations));
  }
  const handler = handlers.get(call.name);
  if (!handler) {
    return failed("The tool was not run: no handler is registered for it in this page.");
  }
  if (signal.aborted) {
    return failed("The tool was not run: the page stopped waiting for this round.");
  }
  try {
    return succeeded(await handler(call.arguments, { signal }));
  } catch (thrown) {
    return failed(messageOf(thrown));
  }
}

/*
 * Runs every call of one round at once and gathers their results in call
 * order, each cut to 32 KB. A call the service marked with a problem, or one
 * with no registered handler, never runs a handler and gets an error result,
 * and no handler starts once signal has aborted. Resolves undefined as soon
 * as signal aborts, whatever the handlers do.
 */
export async function runTools(calls: ToolCall[], handlers: ReadonlyMap<string, ToolHandler>, signal: AbortSignal): Promise<ToolResult[] | undefined> {
  if (signal.aborted) {
    return undefined;
  }
  const stopped = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
  const results = Promise.all(calls.map(async (call) => ({ callID: call.callID, outcome: boundedToolOutcome(await outcomeOf(call, handlers, signal)) })));
  return Promise.race([results, stopped]);
}
