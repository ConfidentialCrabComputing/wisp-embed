import { contextualUpdatesPath } from "@wisp-embed/protocol/contextualUpdate";
import { conversationPath, conversationRecordSchema } from "@wisp-embed/protocol/conversation";
import type { ConversationRecord, Entry } from "@wisp-embed/protocol/conversation";
import { turnPath } from "@wisp-embed/protocol/turn";
import type { ToolCall, ToolResult, TurnEvent, TurnRequest } from "@wisp-embed/protocol/turn";
import { checkedContextualUpdates } from "./contextualUpdates.js";
import { inConversationOrder } from "./sendQueue.js";
import type { Queue } from "./sendQueue.js";
import { notRunWhileClosing, problemOutcome, uncertain } from "./toolOutcomes.js";
import { startRound } from "./toolRound.js";
import type { Round, ToolHandler } from "./toolRound.js";
import { anySignal, expectOK, failureOf, isResponse, parsed, RequestFailed } from "./transport.js";
import type { Transport } from "./transport.js";
import { recover } from "./turnRecovery.js";
import type { Read } from "./turnRecovery.js";
import { connectionLost, failedOutcome, readTurn } from "./turnStream.js";
import type { TurnEnd, TurnOutcome } from "./turnStream.js";

export interface SendOptions {
  onEvent?: (event: TurnEvent) => void;
  signal?: AbortSignal;
}

export interface MessageOptions extends SendOptions {
  contextualUpdates?: string[];
}

export interface Conversation {
  conversationID: string;
  sendMessage: (text: string, options?: MessageOptions) => Promise<TurnOutcome>;
  addContextualUpdate: (text: string) => Promise<void>;
  read: () => Promise<ConversationRecord>;
}

interface Chain {
  sendCount: number;
  round?: Round;
}

interface ConversationState extends Queue {
  sendCount: number;
  chain?: Chain;
}

export interface ConversationContext {
  transport: Transport;
  assistantID: string;
  handlers: ReadonlyMap<string, ToolHandler>;
  conversations: Map<string, ConversationState>;
  activeTurnIDs: Set<string>;
}

interface Target {
  context: ConversationContext;
  state: ConversationState;
  path: string;
  fetchRecord: Read;
}

type ToolCallsEntry = Extract<Entry, { kind: "toolCalls" }>;

type Handling = "run" | "decline";

export function createConversationContext(transport: Transport, assistantID: string, handlers: ReadonlyMap<string, ToolHandler>): ConversationContext {
  return { transport, assistantID, handlers, conversations: new Map<string, ConversationState>(), activeTurnIDs: new Set<string>() };
}

async function runTurn(target: Target, request: TurnRequest, options: SendOptions, own: (turnID: string) => void): Promise<TurnEnd> {
  const { transport } = target.context;
  const answer = await transport.send(target.path, { method: "POST", body: JSON.stringify(request), accept: "text/event-stream", signal: options.signal });
  if (!isResponse(answer) || !answer.ok || !answer.body) {
    return failedOutcome(await failureOf(answer));
  }
  const streamed = await readTurn(answer.body, (event) => {
    if (event.kind === "turn.started") {
      own(event.turnID);
    }
    options.onEvent?.(event);
  });
  if (streamed.started) {
    return recover(target.fetchRecord, streamed.started, transport.closing, options.signal);
  }
  return streamed.outcome;
}

async function resultsFor(target: Target, calls: ToolCall[], options: SendOptions, chain: Chain, handling: Handling): Promise<ToolResult[] | undefined> {
  if (handling === "decline") {
    return calls.map((call) => ({ callID: call.callID, outcome: notRunWhileClosing() }));
  }
  const superseded = () => target.state.sendCount > chain.sendCount;
  const round = startRound(calls, target.context.handlers, { closing: anySignal(target.context.transport.closing, options.signal), superseded });
  chain.round = round;
  if (superseded()) {
    round.cancel();
  }
  try {
    return await round.results;
  } finally {
    chain.round = undefined;
  }
}

/*
 * Sends a Turn, then, while a Turn ends on Client Tool calls, answers them
 * with one results Turn for the whole round, until a Turn completes or fails.
 * With "run", the handlers run (a newer message on this Conversation stops
 * them, or answers a later round cancelled without running them); with
 * "decline", no handler runs. A refused results Turn, such as a round another
 * page answered first, ends the chain: nothing is sent again. From its start
 * until its results are stored, a Turn and its round belong to this client.
 */
async function converse(target: Target, first: TurnRequest, options: SendOptions, chain: Chain, handling: Handling): Promise<TurnOutcome> {
  const { activeTurnIDs } = target.context;
  let owned: string | undefined;
  const release = () => {
    if (owned) {
      activeTurnIDs.delete(owned);
    }
    owned = undefined;
  };
  const own = (turnID: string) => {
    release();
    owned = turnID;
    activeTurnIDs.add(turnID);
  };
  let request = first;
  try {
    for (;;) {
      const ended = await runTurn(target, request, options, own);
      if (ended.status !== "toolResultsRequired") {
        return ended;
      }
      own(ended.turnID);
      const results = await resultsFor(target, ended.calls, options, chain, handling);
      if (!results) {
        return connectionLost;
      }
      request = { toolResults: { turnID: ended.turnID, results } };
    }
  } finally {
    release();
  }
}

async function inChain<T>(state: ConversationState, sendCount: number, work: (chain: Chain) => Promise<T>): Promise<T> {
  const chain: Chain = { sendCount };
  state.chain = chain;
  try {
    return await work(chain);
  } finally {
    if (state.chain === chain) {
      state.chain = undefined;
    }
  }
}

function staleRound(record: ConversationRecord, context: ConversationContext): ToolCallsEntry | undefined {
  const last = record.entries.at(-1);
  if (last?.kind !== "toolCalls" || !last.outstanding || record.openTurn || context.activeTurnIDs.has(last.turnID)) {
    return undefined;
  }
  return last;
}

function interruptedResults(calls: ToolCall[]): ToolResult[] {
  return calls.map((call) => {
    if (call.problem) {
      return { callID: call.callID, outcome: problemOutcome(call.problem, call.violations) };
    }
    return { callID: call.callID, outcome: uncertain("interrupted") };
  });
}

/*
 * Closes a round no Turn of this client is handling (left by a reload, a
 * closed tab, another device or an abandoned send) without running any
 * handler: one results Turn marks every call interrupted (a call the service
 * marked with a problem keeps its error), and the model answers it; a round
 * that answer ends on is declined without running anything. A round whose
 * results Turn is still open is left alone. Answers undefined when there was
 * nothing to close; closed tells whether the service took the results.
 */
async function closeStaleRound(target: Target, chain: Chain, options: SendOptions): Promise<{ outcome: TurnOutcome; closed: boolean } | undefined> {
  const round = staleRound(await target.fetchRecord(options.signal), target.context);
  if (!round) {
    return undefined;
  }
  let closed = false;
  const onEvent = (event: TurnEvent) => {
    if (event.kind === "turn.started") {
      closed = true;
    }
    options.onEvent?.(event);
  };
  const outcome = await converse(target, { toolResults: { turnID: round.turnID, results: interruptedResults(round.calls) } }, { signal: options.signal, onEvent }, chain, "decline");
  return { outcome, closed };
}

function isRefused(outcome: TurnOutcome, code?: string): boolean {
  return outcome.status === "failed" && outcome.httpStatus === 409 && (code === undefined || outcome.code === code);
}

export function createConversationHandle(context: ConversationContext, conversationID: string): Conversation {
  const { transport, assistantID } = context;
  const state = context.conversations.get(conversationID) ?? { sendCount: 0 };
  context.conversations.set(conversationID, state);
  const fetchRecord: Read = async (signal) => {
    const response = await expectOK(await transport.send(conversationPath(assistantID, conversationID), { method: "GET", signal }), 200);
    return parsed(response, conversationRecordSchema);
  };
  const target: Target = { context, state, path: turnPath(assistantID, conversationID), fetchRecord };
  const sendText = async (request: TurnRequest, options: SendOptions, chain: Chain): Promise<TurnOutcome> => {
    const outcome = await converse(target, request, options, chain, "run");
    if (!isRefused(outcome, "toolResultsRequired")) {
      return outcome;
    }
    let closure: Awaited<ReturnType<typeof closeStaleRound>>;
    try {
      closure = await closeStaleRound(target, chain, options);
    } catch (error) {
      if (error instanceof RequestFailed) {
        return failedOutcome(error);
      }
      throw error;
    }
    if (!closure) {
      return outcome;
    }
    if (!closure.closed || isRefused(closure.outcome)) {
      return closure.outcome;
    }
    return converse(target, request, options, chain, "run");
  };
  return {
    conversationID,
    read: async () => {
      const record = await fetchRecord();
      if (!staleRound(record, context)) {
        return record;
      }
      return inConversationOrder(state, transport.closing, async () => {
        if (transport.closing.aborted) {
          throw new RequestFailed("connectionLost");
        }
        return inChain(state, state.sendCount, async (chain) => {
          await closeStaleRound(target, chain, {});
          return fetchRecord();
        });
      });
    },
    addContextualUpdate: async (text) => {
      const body = JSON.stringify({ contextualUpdates: checkedContextualUpdates([text]) });
      await inConversationOrder(state, transport.closing, async () => {
        if (transport.closing.aborted) {
          throw new RequestFailed("connectionLost");
        }
        await expectOK(await transport.send(contextualUpdatesPath(assistantID, conversationID), { method: "POST", body }), 204);
      });
    },
    sendMessage: (text, options = {}) => {
      let request: TurnRequest;
      try {
        request = { message: { text }, contextualUpdates: checkedContextualUpdates(options.contextualUpdates) };
      } catch (error) {
        return Promise.reject(error);
      }
      const stopped = anySignal(transport.closing, options.signal);
      const superseding = !stopped.aborted;
      const active = state.chain;
      if (superseding) {
        state.sendCount += 1;
      }
      const sendCount = state.sendCount;
      const sent = inConversationOrder(state, stopped, async () => {
        if (stopped.aborted) {
          return connectionLost;
        }
        return inChain(state, sendCount, (chain) => sendText(request, options, chain));
      });
      if (superseding) {
        active?.round?.cancel();
      }
      return sent;
    },
  };
}
