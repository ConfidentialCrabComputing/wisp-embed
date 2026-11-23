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

export type TurnDraft = Omit<TurnRequest, "messageID" | "createsConversation">;

export interface Delivery {
  messageID: string;
  creates: boolean;
  body: string;
  stored: () => void;
  ended: () => void;
}

export function storedState(): ConversationState {
  return { sendCount: 0, ticketCount: 0, needsCreation: false, pending: [] };
}

export function startedState(contextualUpdates: string[]): ConversationState {
  return { ...storedState(), needsCreation: true, pending: keptContextualUpdates(contextualUpdates) };
}

/*
 * Fixes a Turn as it first leaves, for every send of it: a message id of its
 * own, the Contextual Updates still waiting for storage first, the latest
 * ten kept, and the creation of a Conversation not yet known to be stored. A
 * creating Turn stays in creating until it is known stored or ends, so a
 * deletion can wait for it; once it is stored, so is the Conversation, and
 * the updates it carried are no longer waiting.
 */
export function deliver(state: ConversationState, draft: TurnDraft): Delivery {
  const pending = [...state.pending];
  const ready = outgoingTurn(state, { ...draft, messageID: crypto.randomUUID() }, pending);
  let ended: () => void = () => undefined;
  if (ready.createsConversation) {
    state.creating = new Promise<void>((resolve) => {
      ended = resolve;
    });
  }
  const stored = () => {
    state.needsCreation = false;
    state.pending.splice(0, pending.length);
    ended();
  };
  return { messageID: ready.messageID, creates: ready.createsConversation === true, body: JSON.stringify(ready), stored, ended: () => ended() };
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
