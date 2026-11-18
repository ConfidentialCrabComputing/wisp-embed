import type { ToolHandler } from "../../src/toolRound.js";

export const cancelled = { status: "cancelled", message: "The End User sent a new message, so the handler was stopped. Whether the action happened is unknown." };

export function hanging(signals: AbortSignal[]): ToolHandler {
  return (_args, { signal }) => {
    signals.push(signal);
    return new Promise(() => undefined);
  };
}
