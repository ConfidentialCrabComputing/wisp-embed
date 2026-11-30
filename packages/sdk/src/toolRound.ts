import { boundedToolOutcome } from "@usewisp/embed-protocol/toolResult";
import type { ToolOutcome, UncertainStatus } from "@usewisp/embed-protocol/toolResult";
import type { ToolCall, ToolResult } from "@usewisp/embed-protocol/turn";
import { declined, declinedMessage, failed, messageOf, problemOutcome, succeeded, uncertain } from "./toolOutcomes.js";

export type ToolHandler = (args: ToolCall["arguments"], context: { signal: AbortSignal }) => unknown;

export class ToolDeclined extends Error {
  constructor(message = declinedMessage) {
    super(message);
    this.name = "ToolDeclined";
  }
}

export const graceMs = 2_000;

const defaultTimeoutSeconds = 30;

type StopReason = Exclude<UncertainStatus, "interrupted">;

export interface Round {
  results: Promise<ToolResult[] | undefined>;
  cancel: () => void;
}

interface RoundControl {
  closing: AbortSignal;
  superseded: () => boolean;
}

interface CallRun {
  outcome: Promise<ToolOutcome>;
  stop: (reason: StopReason) => void;
}

/*
 * Runs one handler from its start to one final outcome. The call is stopped,
 * with its signal aborted, when its absolute deadline passes (a timer woken
 * early waits again; one the browser woke late stops it then) or when stop()
 * is called; the first reason is kept. Until a stop, a value or a throw is
 * the call's real outcome, a thrown ToolDeclined being the End User's
 * refusal. After it, a value returned within two seconds of the stop is
 * kept, and a throw, or nothing within those two seconds, gives the
 * uncertain status. Nothing that arrives after the final outcome changes
 * anything.
 */
function runCall(call: ToolCall, handler: ToolHandler, control: RoundControl): CallRun {
  const controller = new AbortController();
  const deadline = Date.now() + (call.timeoutSeconds ?? defaultTimeoutSeconds) * 1000;
  let stoppedAt: number | undefined;
  let reason: StopReason = "timed_out";
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  let resolveOutcome: (outcome: ToolOutcome) => void = () => undefined;
  const outcome = new Promise<ToolOutcome>((resolve) => {
    resolveOutcome = resolve;
  });
  const onClosing = () => finish(uncertain("cancelled"));
  const finish = (final: ToolOutcome) => {
    if (finished) {
      return;
    }
    finished = true;
    clearTimeout(deadlineTimer);
    clearTimeout(graceTimer);
    control.closing.removeEventListener("abort", onClosing);
    resolveOutcome(final);
  };
  const stop = (why: StopReason) => {
    if (finished || stoppedAt !== undefined) {
      return;
    }
    stoppedAt = Date.now();
    reason = why;
    graceTimer = setTimeout(() => finish(uncertain(reason)), graceMs);
    controller.abort();
  };
  const pastGrace = () => stoppedAt !== undefined && Date.now() - stoppedAt > graceMs;
  const watchDeadline = () => {
    const left = deadline - Date.now();
    if (left <= 0) {
      stop("timed_out");
      return;
    }
    deadlineTimer = setTimeout(watchDeadline, left);
  };
  const run = async () => {
    if (control.closing.aborted || control.superseded()) {
      finish(uncertain("cancelled"));
      return;
    }
    watchDeadline();
    let value: unknown;
    try {
      value = await handler(call.arguments, { signal: AbortSignal.any([controller.signal, control.closing]) });
    } catch (thrown) {
      if (stoppedAt === undefined) {
        if (thrown instanceof ToolDeclined) {
          finish(declined(thrown.message));
          return;
        }
        finish(failed(messageOf(thrown)));
        return;
      }
      finish(uncertain(reason));
      return;
    }
    if (pastGrace()) {
      finish(uncertain(reason));
      return;
    }
    finish(succeeded(value));
  };
  control.closing.addEventListener("abort", onClosing, { once: true });
  void run();
  return { outcome, stop };
}

function settledRun(outcome: ToolOutcome): CallRun {
  return { outcome: Promise.resolve(outcome), stop: () => undefined };
}

/*
 * Runs every call of one round at once and gathers one final result per call,
 * in call order, each cut to 32 KB. A call the service marked with a problem,
 * or one with no registered handler, never runs a handler and gets an error
 * result. No handler starts once the round's chain is superseded by a newer
 * message; cancel() stops the running ones with their grace, keeping results
 * already settled. Resolves undefined as soon as closing aborts.
 */
export function startRound(calls: ToolCall[], handlers: ReadonlyMap<string, ToolHandler>, control: RoundControl): Round {
  const runFor = (call: ToolCall): CallRun => {
    const handler = handlers.get(call.name);
    if (call.problem) {
      return settledRun(problemOutcome(call.problem, call.violations));
    }
    if (!handler) {
      return settledRun(failed("The tool was not run: no handler is registered for it in this page."));
    }
    return runCall(call, handler, control);
  };
  const runs = calls.map((call) => ({ callID: call.callID, run: runFor(call) }));
  const stopped = new Promise<undefined>((resolve) => {
    control.closing.addEventListener("abort", () => resolve(undefined), { once: true });
    if (control.closing.aborted) {
      resolve(undefined);
    }
  });
  const gathered = Promise.all(runs.map(async ({ callID, run }) => ({ callID, outcome: boundedToolOutcome(await run.outcome) })));
  return {
    results: Promise.race([gathered, stopped]),
    cancel: () => {
      for (const { run } of runs) {
        run.stop("cancelled");
      }
    },
  };
}
