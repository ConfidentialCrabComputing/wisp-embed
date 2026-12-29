import { jsonValueSchema } from "@usewisp/embed-protocol/toolResult";
import type { ToolOutcome, UncertainStatus } from "@usewisp/embed-protocol/toolResult";
import type { ToolCall, ToolResult } from "@usewisp/embed-protocol/turn";

const problemMessages: Record<NonNullable<ToolCall["problem"]>, string> = {
  malformedArguments: "The tool was not run: its arguments were not a JSON object.",
  unknownTool: "The tool was not run: no tool of this name is defined.",
  invalidArguments: "The tool was not run: its arguments do not match its parameters.",
};

const uncertainMessages: Record<UncertainStatus, string> = {
  cancelled: "The End User sent a new message, so the handler was stopped. Whether the action happened is unknown.",
  timed_out: "The handler did not finish within its timeout and was stopped. Whether the action happened is unknown.",
  interrupted: "The page running the handler was reloaded, closed or replaced before its result arrived. Whether the action happened is unknown.",
};

export const declinedMessage = "The End User declined the confirmation card. Nothing was saved.";

export function failed(message: string): ToolOutcome {
  return { status: "error", message };
}

export function declined(message: string): ToolOutcome {
  return { status: "declined", message };
}

export function uncertain(status: UncertainStatus): ToolOutcome {
  return { status, message: uncertainMessages[status] };
}

export function skipped(): ToolOutcome {
  return failed("The tool was not run: the End User sent a new message before it started. Do not call it again before you read that message.");
}

export function stoppedByEndUser(): ToolOutcome {
  return { status: "cancelled", message: "The End User stopped the reply, so the handler was stopped. Whether the action happened is unknown." };
}

export function notRunAfterStop(): ToolOutcome {
  return failed("The tool was not run: the End User stopped the reply before it started.");
}

export function notRunWhileClosing(): ToolOutcome {
  return failed("The tool was not run: the page was closing calls an earlier page left open.");
}

export function problemOutcome(problem: NonNullable<ToolCall["problem"]>, violations: string[] = []): ToolOutcome {
  if (violations.length > 0) {
    return failed(`${problemMessages[problem]} ${violations.join("; ")}.`);
  }
  return failed(problemMessages[problem]);
}

export function messageOf(thrown: unknown): string {
  if (thrown instanceof Error) {
    return thrown.message;
  }
  if (typeof thrown === "string") {
    return thrown;
  }
  return "The tool failed.";
}

export function succeeded(value: unknown): ToolOutcome {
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

export function interruptedResults(calls: ToolCall[]): ToolResult[] {
  return calls.map((call) => {
    if (call.problem) {
      return { callID: call.callID, outcome: problemOutcome(call.problem, call.violations) };
    }
    return { callID: call.callID, outcome: uncertain("interrupted") };
  });
}
