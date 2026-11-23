import { maxContextualUpdatesPerRequest } from "@wisp-embed/protocol/contextualUpdate";
import type { TurnRequest } from "@wisp-embed/protocol/turn";
import { keptContextualUpdates } from "./contextualUpdates.js";
import type { Queue } from "./sendQueue.js";
import type { Round } from "./toolRound.js";

export interface Chain {
  sendCount: number;
  round?: Round;
}

export interface ConversationState extends Queue {
  sendCount: number;
  ticketCount: number;
  needsCreation: boolean;
  pending: string[];
  creating?: Promise<void>;
  chain?: Chain;
}

export interface Delivery {
  request: TurnRequest;
  started: () => void;
  ended: () => void;
}

export function storedState(): ConversationState {
  return { sendCount: 0, ticketCount: 0, needsCreation: false, pending: [] };
}

export function startedState(contextualUpdates: string[]): ConversationState {
  return { ...storedState(), needsCreation: true, pending: keptContextualUpdates(contextualUpdates) };
}

/*
 * Completes a Turn as it leaves: the Contextual Updates still waiting for
 * storage go first, the latest ten kept, and a Conversation not yet known to
 * be stored is created by it. A creating Turn stays in creating until it
 * starts or ends, so a deletion can wait for it; once it starts, the
 * Conversation is stored and the updates it carried are no longer waiting.
 */
export function deliver(state: ConversationState, request: TurnRequest): Delivery {
  const pending = [...state.pending];
  const ready = outgoingTurn(state, request, pending);
  let ended: () => void = () => undefined;
  if (ready.createsConversation) {
    state.creating = new Promise<void>((resolve) => {
      ended = resolve;
    });
  }
  const started = () => {
    state.needsCreation = false;
    state.pending.splice(0, pending.length);
    ended();
  };
  return { request: ready, started, ended: () => ended() };
}

function outgoingTurn(state: ConversationState, request: TurnRequest, pending: string[]): TurnRequest {
  const ready: TurnRequest = { ...request };
  const contextualUpdates = [...pending, ...(request.contextualUpdates ?? [])].slice(-maxContextualUpdatesPerRequest);
  if (contextualUpdates.length > 0) {
    ready.contextualUpdates = contextualUpdates;
  }
  if (state.needsCreation) {
    ready.createsConversation = true;
  }
  return ready;
}
