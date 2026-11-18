import { conversationPath, conversationRecordSchema } from "@wisp-embed/protocol/conversation";
import type { ConversationRecord } from "@wisp-embed/protocol/conversation";
import { turnPath } from "@wisp-embed/protocol/turn";
import type { OpenTurn, TurnEvent, TurnRequest } from "@wisp-embed/protocol/turn";
import { runTools } from "./toolRound.js";
import type { ToolHandler } from "./toolRound.js";
import { anySignal, expectOK, isResponse, parsed, failureOf, RequestFailed } from "./transport.js";
import type { Transport } from "./transport.js";
import { connectionLost, readTurn } from "./turnStream.js";
import type { TurnEnd, TurnOutcome } from "./turnStream.js";

export interface SendOptions {
  onEvent?: (event: TurnEvent) => void;
  signal?: AbortSignal;
}

export interface Conversation {
  conversationID: string;
  sendMessage: (text: string, options?: SendOptions) => Promise<TurnOutcome>;
  read: () => Promise<ConversationRecord>;
}

interface ConversationContext {
  transport: Transport;
  assistantID: string;
  handlers: ReadonlyMap<string, ToolHandler>;
  sendQueues: Map<string, Promise<unknown>>;
}

type Read = (signal?: AbortSignal) => Promise<ConversationRecord>;

const terminalKinds: readonly string[] = ["assistantMessage", "toolCalls", "turnFailed"];

const firstPollMs = 500;
const longestPollMs = 2_000;
const readTimeoutMs = 10_000;

function failedOutcome(failure: RequestFailed): TurnOutcome {
  return { status: "failed", reason: failure.reason, httpStatus: failure.httpStatus };
}

function isRetryable(failure: RequestFailed): boolean {
  return failure.reason === "connectionLost" || (failure.httpStatus ?? 0) >= 500;
}

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function readBudget(leaseLeft: number): number {
  if (leaseLeft <= 0) {
    return readTimeoutMs;
  }
  return Math.min(readTimeoutMs, leaseLeft);
}

/*
 * Waits for the stored outcome of a Turn whose stream was lost: re-reads the
 * Conversation while that Turn still holds it, and resolves from its terminal
 * entry. Calls it ended on are returned only while they are still
 * outstanding. A Turn that let go without one, a deleted Conversation, another
 * refusal, the caller's abort, a closed client or the lease's expiry, by the
 * browser's clock, end the wait; lost connections and 5xx answers are read
 * again. The first read always happens, so a browser clock ahead of the
 * service's cannot skip it; each read and pause stays within ten seconds and,
 * while any is left, the lease. Nothing is resent.
 */
async function recover(read: Read, started: OpenTurn, closing: AbortSignal, signal: AbortSignal | undefined): Promise<TurnEnd> {
  const leaseEndsAt = Date.parse(started.expiresAt);
  const stopped = anySignal(closing, signal);
  for (let wait = firstPollMs, first = true; ; wait = Math.min(wait * 2, longestPollMs), first = false) {
    const left = leaseEndsAt - Date.now();
    if (stopped.aborted || (!first && left <= 0)) {
      return connectionLost;
    }
    let record: ConversationRecord | undefined;
    try {
      record = await read(anySignal(AbortSignal.timeout(readBudget(left)), signal));
    } catch (error) {
      if (!(error instanceof RequestFailed)) {
        throw error;
      }
      if (!isRetryable(error)) {
        return failedOutcome(error);
      }
    }
    const terminal = record?.entries.find((entry) => entry.turnID === started.turnID && terminalKinds.includes(entry.kind));
    if (terminal?.kind === "assistantMessage") {
      return { status: "completed", text: terminal.text };
    }
    if (terminal?.kind === "toolCalls" && terminal.outstanding) {
      return { status: "toolResultsRequired", turnID: started.turnID, calls: terminal.calls };
    }
    if (terminal?.kind === "toolCalls") {
      return connectionLost;
    }
    if (terminal?.kind === "turnFailed") {
      return { status: "failed", reason: terminal.reason };
    }
    if (record && record.openTurn?.turnID !== started.turnID) {
      return connectionLost;
    }
    await pause(Math.min(wait, leaseEndsAt - Date.now()), stopped);
  }
}

async function runTurn(context: ConversationContext, path: string, read: Read, request: TurnRequest, options: SendOptions): Promise<TurnEnd> {
  const answer = await context.transport.send(path, { method: "POST", body: JSON.stringify(request), accept: "text/event-stream", signal: options.signal });
  if (!isResponse(answer) || !answer.ok || !answer.body) {
    return failedOutcome(await failureOf(answer));
  }
  const streamed = await readTurn(answer.body, options.onEvent);
  if (streamed.started) {
    return recover(read, streamed.started, context.transport.closing, options.signal);
  }
  return streamed.outcome;
}

/*
 * Sends a message, then, while the Turn ends on Client Tool calls, runs them
 * and opens one results Turn for the whole round, until a Turn completes or
 * fails.
 */
async function converse(context: ConversationContext, path: string, read: Read, text: string, options: SendOptions): Promise<TurnOutcome> {
  let request: TurnRequest = { message: { text } };
  for (;;) {
    const ended = await runTurn(context, path, read, request, options);
    if (ended.status !== "toolResultsRequired") {
      return ended;
    }
    const results = await runTools(ended.calls, context.handlers, anySignal(context.transport.closing, options.signal));
    if (!results) {
      return connectionLost;
    }
    request = { toolResults: { turnID: ended.turnID, results } };
  }
}

function settledOrStopped(previous: Promise<unknown>, stopped: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    stopped.addEventListener("abort", () => resolve(), { once: true });
    void previous.then(() => resolve());
    if (stopped.aborted) {
      resolve();
    }
  });
}

/*
 * Runs one send at a time per Conversation of a client: a message sent while
 * an earlier one is still being answered, its Client Tools included, waits
 * for that answer. An abort or close() ends the wait; later sends still wait
 * for every earlier one.
 */
function inSendOrder(sendQueues: Map<string, Promise<unknown>>, conversationID: string, stopped: AbortSignal, send: () => Promise<TurnOutcome>): Promise<TurnOutcome> {
  const previous = sendQueues.get(conversationID);
  let current: Promise<TurnOutcome>;
  if (previous) {
    current = settledOrStopped(previous, stopped).then(send);
  } else {
    current = send();
  }
  const tail = Promise.allSettled([previous, current]);
  sendQueues.set(conversationID, tail);
  void tail.then(() => {
    if (sendQueues.get(conversationID) === tail) {
      sendQueues.delete(conversationID);
    }
  });
  return current;
}

export function createConversationHandle(context: ConversationContext, conversationID: string): Conversation {
  const { transport, assistantID } = context;
  const read: Read = async (signal) => {
    const response = await expectOK(await transport.send(conversationPath(assistantID, conversationID), { method: "GET", signal }), 200);
    return parsed(response, conversationRecordSchema);
  };
  const path = turnPath(assistantID, conversationID);
  return {
    conversationID,
    read: () => read(),
    sendMessage: (text, options = {}) => inSendOrder(context.sendQueues, conversationID, anySignal(transport.closing, options.signal), () => converse(context, path, read, text, options)),
  };
}
