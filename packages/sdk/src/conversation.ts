import { contextualUpdatesPath } from "@usewisp/embed-protocol/contextualUpdate";
import { conversationPath, conversationRecordSchema } from "@usewisp/embed-protocol/conversation";
import type { ConversationRecord, Entry } from "@usewisp/embed-protocol/conversation";
import { imagePath } from "@usewisp/embed-protocol/image";
import { streamFailureReasons, turnPath } from "@usewisp/embed-protocol/turn";
import type { StreamFailureReason, ToolCall, ToolResult } from "@usewisp/embed-protocol/turn";
import { readCapabilities } from "./capabilities.js";
import { abortable } from "./channelService.js";
import { checkedContextualUpdates, keptContextualUpdates } from "./contextualUpdates.js";
import { confirmStored, creationSettled, storedState } from "./conversationState.js";
import type { Chain, ConversationState, TurnDraft } from "./conversationState.js";
import { deleteDocument, dropSentDocuments, heldDocuments, prepareDocument, sendWithDocuments, uploadSlots } from "./messageDocuments.js";
import type { PreparedDocument, UploadSlots } from "./messageDocuments.js";
import { checkedText, imageMessage, readImageFile } from "./messageImages.js";
import { inConversationOrder } from "./sendQueue.js";
import { interruptedResults, notRunWhileClosing } from "./toolOutcomes.js";
import { startRound } from "./toolRound.js";
import type { ToolHandler } from "./toolRound.js";
import { anySignal, expectOK, parsed, RequestFailed } from "./transport.js";
import type { LocalFailureReason, Transport } from "./transport.js";
import { deliverTurn } from "./turnDelivery.js";
import type { DeliveryOptions, DeliveryTarget, Read } from "./turnDelivery.js";
import { aborted, failedOutcome, failedSendOutcome } from "./turnStream.js";
import type { ConversationEvent, TurnOutcome } from "./turnStream.js";

export interface MessageOptions extends DeliveryOptions {
  contextualUpdates?: string[];
  images?: Blob[];
  documents?: PreparedDocument[];
}

export interface Conversation {
  conversationID: string;
  sendMessage: (text: string, options?: MessageOptions) => Promise<TurnOutcome>;
  addContextualUpdate: (text: string, signal?: AbortSignal) => Promise<void>;
  read: (signal?: AbortSignal) => Promise<ConversationRecord>;
  readHistory: (signal?: AbortSignal, options?: { observeStatus?: false }) => Promise<ConversationRecord>;
  readImage: (sequence: number, position: number, signal?: AbortSignal) => Promise<Blob>;
  prepareDocument: (file: Blob, name: string, signal?: AbortSignal) => Promise<PreparedDocument>;
  removeDocument: (document: PreparedDocument, signal?: AbortSignal) => Promise<void>;
  creationSettled: () => Promise<void>;
  abandon: () => void;
  delete: (signal?: AbortSignal) => Promise<void>;
}


export interface ConversationContext {
  transport: Transport;
  assistantID: string;
  handlers: ReadonlyMap<string, ToolHandler>;
  conversations: Map<string, ConversationState>;
  activeTurnIDs: Set<string>;
  uploads: UploadSlots;
}

interface Target extends DeliveryTarget {
  context: ConversationContext;
}

type ToolCallsEntry = Extract<Entry, { kind: "toolCalls" }>;

/*
 * Deletes a Conversation from the service once a creating Turn, the send that
 * runs and its document work (uploads, and sends with documents, which upload
 * again an expired one) have settled, since an upload would store it again.
 * A Conversation the service does not hold counts as deleted. Once that work
 * has settled, sends no longer create the Conversation. A failed or aborted
 * deletion drops only the sent documents, so a running upload still counts.
 */
async function deleteOnService(transport: Transport, assistantID: string, conversationID: string, state: ConversationState, signal?: AbortSignal): Promise<void> {
  try {
    await abortable(settledWork(state), anySignal(transport.closing, signal)).catch(() => {
      throw new RequestFailed("aborted");
    });
    state.needsCreation = false;
    state.pending.splice(0);
    await expectOK(await transport.send(conversationPath(assistantID, conversationID), { method: "DELETE", signal }), 204).catch((error: unknown) => {
      if (!(error instanceof RequestFailed && error.code === "conversationNotFound")) {
        throw error;
      }
    });
  } catch (error) {
    dropSentDocuments(state.documents);
    throw error;
  }
  state.documents = heldDocuments();
}

async function settledWork(state: ConversationState): Promise<void> {
  await creationSettled(state);
  await state.tail;
  while (state.documentWork.size > 0) {
    await Promise.allSettled([...state.documentWork]);
  }
}

async function documentWork<T>(state: ConversationState, work: () => Promise<T>): Promise<T> {
  const running = work();
  state.documentWork.add(running);
  try {
    return await running;
  } finally {
    state.documentWork.delete(running);
  }
}

type Handling = "run" | "decline";

export function createConversationContext(transport: Transport, assistantID: string, handlers: ReadonlyMap<string, ToolHandler>): ConversationContext {
  return { transport, assistantID, handlers, conversations: new Map<string, ConversationState>(), activeTurnIDs: new Set<string>(), uploads: uploadSlots() };
}

async function resultsFor(target: Target, calls: ToolCall[], options: DeliveryOptions, chain: Chain, handling: Handling): Promise<ToolResult[] | undefined> {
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
 * "decline", no handler runs. A round recovered from history instead of a
 * live stream is answered interrupted without running anything; rounds the
 * live answer to that ends on follow the chain's handling. A refused results Turn, such as a round another page
 * answered first, ends the chain: nothing is sent again. From its start until
 * its results are stored, a Turn and its round belong to this client.
 */
async function converse(target: Target, first: TurnDraft, options: DeliveryOptions, chain: Chain, handling: Handling, onStored?: () => void): Promise<TurnOutcome> {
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
  let recovered: true | undefined;
  try {
    for (;;) {
      if (request.toolResults) {
        options.onEvent?.({ kind: "tool.results", turnID: request.toolResults.turnID, results: request.toolResults.results, recovered });
      }
      const ended = await deliverTurn(target, request, options, own, onStored);
      if (ended.status !== "toolResultsRequired") {
        return ended;
      }
      own(ended.turnID);
      recovered = ended.recovered;
      if (ended.recovered) {
        request = { toolResults: { turnID: ended.turnID, results: interruptedResults(ended.calls) } };
        continue;
      }
      const results = await resultsFor(target, ended.calls, options, chain, handling);
      if (!results) {
        return aborted;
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
  if (last?.kind !== "toolCalls" || !last.outstanding || record.runningMessageID !== null || context.activeTurnIDs.has(last.turnID)) {
    return undefined;
  }
  return last;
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
async function closeStaleRound(target: Target, chain: Chain, options: DeliveryOptions): Promise<{ outcome: TurnOutcome; closed: boolean } | undefined> {
  const round = staleRound(await target.fetchRecord(options.signal), target.context);
  if (!round) {
    return undefined;
  }
  let closed = false;
  const onEvent = (event: ConversationEvent) => {
    if (event.kind === "turn.started") {
      closed = true;
    }
    options.onEvent?.(event);
  };
  const outcome = await converse(
    target,
    { toolResults: { turnID: round.turnID, results: interruptedResults(round.calls) } },
    { signal: options.signal, onEvent },
    chain,
    "decline",
    () => {
      closed = true;
    },
  );
  return { outcome, closed };
}

function isLocal(reason: StreamFailureReason | LocalFailureReason): reason is LocalFailureReason {
  return !(streamFailureReasons as readonly string[]).includes(reason);
}

function isRefused(outcome: TurnOutcome, code?: string): boolean {
  return outcome.status === "failed" && outcome.httpStatus === 409 && (code === undefined || outcome.code === code);
}

export function createConversationHandle(context: ConversationContext, conversationID: string): Conversation {
  const { transport, assistantID } = context;
  const state = context.conversations.get(conversationID.toLowerCase()) ?? storedState();
  context.conversations.set(conversationID.toLowerCase(), state);
  const fetchRecord: Read = async (signal, observeStatus) => {
    const response = await expectOK(await transport.send(conversationPath(assistantID, conversationID), { method: "GET", signal, observeStatus }), 200);
    const record = await parsed(response, conversationRecordSchema);
    if (record.entries.length > 0 || record.runningMessageID === null) {
      confirmStored(state);
    }
    return record;
  };
  const target: Target = { context, transport, state, path: turnPath(assistantID, conversationID), fetchRecord };
  let ended = false;
  const refuseEnded = () => {
    if (ended) {
      throw new RequestFailed("aborted");
    }
  };
  const documentTarget = { transport, assistantID, conversationID, uploads: context.uploads };
  const sendText = async (request: TurnDraft, options: DeliveryOptions, chain: Chain, onStored: () => void): Promise<TurnOutcome> => {
    const outcome = await converse(target, request, options, chain, "run", onStored);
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
    return converse(target, request, options, chain, "run", onStored);
  };
  return {
    conversationID,
    readHistory: (signal, options = {}) => fetchRecord(signal, options.observeStatus),
    creationSettled: () => creationSettled(state),
    abandon: () => {
      state.needsCreation = false;
      state.pending.splice(0);
    },
    delete: (signal) => {
      ended = true;
      return deleteOnService(transport, assistantID, conversationID, state, signal);
    },
    read: async (signal) => {
      const record = await fetchRecord(signal);
      if (!staleRound(record, context)) {
        return record;
      }
      const stopped = anySignal(transport.closing, signal);
      return inConversationOrder(state, stopped, async () => {
        if (stopped.aborted) {
          throw new RequestFailed("aborted");
        }
        return inChain(state, state.sendCount, async (chain) => {
          const closure = await closeStaleRound(target, chain, { signal });
          if (closure && !closure.closed && closure.outcome.status === "failed" && isLocal(closure.outcome.reason)) {
            const { reason, httpStatus, code, retryAt, cause } = closure.outcome;
            throw new RequestFailed(reason, httpStatus, code, retryAt, cause);
          }
          return fetchRecord(signal, false);
        });
      });
    },
    addContextualUpdate: async (text, signal) => {
      refuseEnded();
      const body = JSON.stringify({ contextualUpdates: checkedContextualUpdates([text]) });
      const stopped = anySignal(transport.closing, signal);
      await inConversationOrder(state, stopped, async () => {
        if (stopped.aborted) {
          throw new RequestFailed("aborted");
        }
        if (state.needsCreation || state.pending.length > 0) {
          state.pending = keptContextualUpdates([...state.pending, text]);
          return;
        }
        await expectOK(await transport.send(contextualUpdatesPath(assistantID, conversationID), { method: "POST", body, signal }), 204);
      });
    },
    readImage: (sequence, position, signal) => readImageFile(transport, imagePath(assistantID, conversationID, sequence, position), signal),
    prepareDocument: async (file, name, signal) => {
      refuseEnded();
      const stopped = anySignal(transport.closing, signal);
      const capabilities = await readCapabilities(transport, assistantID, stopped);
      refuseEnded();
      return documentWork(state, () => prepareDocument(documentTarget, state.documents, capabilities, file, name, stopped));
    },
    removeDocument: (document, signal) => {
      context.conversations.get(document.conversationID.toLowerCase())?.documents.prepared.delete(document);
      return deleteDocument({ ...documentTarget, conversationID: document.conversationID }, document.documentID, signal);
    },
    sendMessage: (text, options = {}) => {
      if (ended) {
        return Promise.resolve(aborted);
      }
      const documents = options.documents ?? [];
      const send = () => sendWithDocuments(documentTarget, documents, (documentIDs, accepted) => sendOnce(text, options, documentIDs, accepted), anySignal(transport.closing, options.signal));
      if (documents.length === 0) {
        return send();
      }
      return documentWork(state, send);
    },
  };

  function sendOnce(text: string, options: MessageOptions, documentIDs: string[], onStored: () => void): Promise<TurnOutcome> {
    let request: TurnDraft;
    try {
      request = { message: { text: checkedText(text) }, contextualUpdates: checkedContextualUpdates(options.contextualUpdates) };
      if (documentIDs.length > 0) {
        request.message = { text: request.message?.text ?? text, documents: documentIDs };
      }
    } catch (error) {
      return Promise.reject(error);
    }
    const stopped = anySignal(transport.closing, options.signal);
    if (!stopped.aborted) {
      state.ticketCount += 1;
    }
    const ticket = state.ticketCount;
    const supersede = (running: Chain | undefined) => {
      if (!stopped.aborted) {
        state.sendCount = Math.max(state.sendCount, ticket);
        running?.round?.cancel();
      }
    };
    const admitted = imageMessage(request, text, [...(options.images ?? [])], () => readCapabilities(transport, assistantID, stopped), () => supersede(state.chain));
    const active = state.chain;
    const sent = inConversationOrder(state, stopped, async () => {
      let ready: TurnDraft | undefined = request;
      if (admitted) {
        ready = await admitted.catch(() => undefined);
      }
      if (!ready || stopped.aborted) {
        return aborted;
      }
      return inChain(state, ticket, (chain) => sendText(ready, options, chain, onStored));
    });
    if (!admitted) {
      supersede(active);
      return sent;
    }
    return admitted.then(() => sent, failedSendOutcome);
  }
}
