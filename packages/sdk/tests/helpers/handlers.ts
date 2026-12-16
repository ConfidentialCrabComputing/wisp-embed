import type { ToolHandler } from "../../src/toolRound.js";

export const cancelled = { status: "cancelled", message: "The End User sent a new message, so the handler was stopped. Whether the action happened is unknown." };

export const skipped = { status: "error", message: "The tool was not run: the End User sent a new message before it started. Do not call it again before you read that message." };

export function hanging(signals: AbortSignal[]): ToolHandler {
  return (_args, { signal }) => {
    signals.push(signal);
    return new Promise(() => undefined);
  };
}
