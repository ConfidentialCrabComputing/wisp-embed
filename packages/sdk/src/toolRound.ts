import { boundedToolOutcome, resultBytesPerCall } from "@usewisp/embed-protocol/toolResult";
import type { ToolOutcome } from "@usewisp/embed-protocol/toolResult";
import type { ToolCall, ToolResult } from "@usewisp/embed-protocol/turn";
import { declined, declinedMessage, failed, messageOf, notRunAfterStop, problemOutcome, skipped, stoppedByEndUser, succeeded, uncertain } from "./toolOutcomes.js";

export type ToolHandler = (args: ToolCall["arguments"], context: { signal: AbortSignal }) => unknown;

export class ToolDeclined extends Error {
  constructor(message = declinedMessage) {
    super(message);
    this.name = "ToolDeclined";
  }
}

export const graceMs = 2_000;

const maxActiveCalls = 5;

const defaultTimeoutSeconds = 30;

export interface Round {
  results: Promise<ToolResult[] | undefined>;
  cancel: () => void;
  stop: () => void;
}

interface RoundControl {
  closing: AbortSignal;
  superseded: () => boolean;
  onReady?: (round: Round) => void;
}

interface CallRun {
  outcome: Promise<ToolOutcome>;
  stop: (ending: ToolOutcome) => void;
}

interface QueuedCall {
  call: ToolCall;
  settle: (outcome: ToolOutcome) => void;
}

function unhandled(): ToolOutcome {
  return failed("The tool was not run: no handler is registered for it in this page.");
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
  let ending = uncertain("timed_out");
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
  const stop = (why: ToolOutcome) => {
    if (finished || stoppedAt !== undefined) {
      return;
    }
    stoppedAt = Date.now();
    ending = why;
    graceTimer = setTimeout(() => finish(ending), graceMs);
    controller.abort();
  };
  const pastGrace = () => stoppedAt !== undefined && Date.now() - stoppedAt > graceMs;
  const watchDeadline = () => {
    const left = deadline - Date.now();
    if (left <= 0) {
      stop(uncertain("timed_out"));
      return;
    }
    deadlineTimer = setTimeout(watchDeadline, left);
  };
  const run = async () => {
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
      finish(ending);
      return;
    }
    if (pastGrace()) {
      finish(ending);
      return;
    }
    finish(succeeded(value));
  };
  control.closing.addEventListener("abort", onClosing, { once: true });
  void run();
  return { outcome, stop };
}

/*
 * Runs the calls of one round, at most five handlers at once, in call order,
 * and gathers one final result per call, in call order, each cut to its share
 * of the round (32 KB, less past 16 calls, so that the round stays in 512 KB). A
 * call waits in the queue until a running call reaches its final outcome, and
 * its timeout starts with its handler, the one registered when it starts. A call the service marked with a
 * problem, or one with no registered handler, never runs a handler, takes no
 * place and gets an error result. Once the round is cancelled, its chain
 * superseded by a newer message or its client closing, no queued handler
 * starts: each queued call gets the error result "not run". cancel() also
 * stops the running ones with their grace, keeping results already settled.
 * stop() does the same for the End User's Stop, with results that say so.
 * Resolves undefined as soon as closing aborts. onReady gets the round
 * before the first handler starts, so a handler can stop the round at once.
 */
export function startRound(calls: ToolCall[], handlers: ReadonlyMap<string, ToolHandler>, control: RoundControl): Round {
  const queue: QueuedCall[] = [];
  const activeRuns = new Set<CallRun>();
  let ended = false;
  let notRun = skipped;
  let ending = uncertain("cancelled");
  const mayStart = () => !ended && !control.closing.aborted && !control.superseded();
  const drain = () => {
    for (const queued of queue.splice(0)) {
      queued.settle(notRun());
    }
  };
  const pump = () => {
    while (activeRuns.size < maxActiveCalls) {
      const next = queue.shift();
      if (!next) {
        return;
      }
      if (!mayStart()) {
        next.settle(notRun());
        drain();
        return;
      }
      const handler = handlers.get(next.call.name);
      if (!handler) {
        next.settle(unhandled());
        continue;
      }
      const run = runCall(next.call, handler, control);
      activeRuns.add(run);
      if (ended) {
        run.stop(ending);
      }
      void run.outcome.then((outcome) => {
        activeRuns.delete(run);
        next.settle(outcome);
        pump();
      });
    }
  };
  const outcomeFor = (call: ToolCall): Promise<ToolOutcome> => {
    if (call.problem) {
      return Promise.resolve(problemOutcome(call.problem, call.violations));
    }
    if (!handlers.has(call.name)) {
      return Promise.resolve(unhandled());
    }
    return new Promise((settle) => queue.push({ call, settle }));
  };
  const outcomes = calls.map((call) => ({ callID: call.callID, outcome: outcomeFor(call) }));
  const stopped = new Promise<undefined>((resolve) => {
    const onClosing = () => {
      ended = true;
      drain();
      resolve(undefined);
    };
    control.closing.addEventListener("abort", onClosing, { once: true });
    if (control.closing.aborted) {
      onClosing();
    }
  });
  const share = resultBytesPerCall(calls.length);
  const gathered = Promise.all(outcomes.map(async ({ callID, outcome }) => ({ callID, outcome: boundedToolOutcome(await outcome, share) })));
  const cancel = () => {
    ended = true;
    drain();
    for (const run of activeRuns) {
      run.stop(ending);
    }
  };
  const round: Round = {
    results: Promise.race([gathered, stopped]),
    cancel,
    stop: () => {
      notRun = notRunAfterStop;
      ending = stoppedByEndUser();
      cancel();
    },
  };
  control.onReady?.(round);
  pump();
  return round;
}
