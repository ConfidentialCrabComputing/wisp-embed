import { maxContextualUpdatesPerRequest } from "@usewisp/embed-protocol/contextualUpdate";
import type { TurnCancelResponse, TurnRequest } from "@usewisp/embed-protocol/turn";
import { keptContextualUpdates } from "./contextualUpdates.js";
import { heldDocuments } from "./messageDocuments.js";
import type { HeldDocuments } from "./messageDocuments.js";
import type { Queue } from "./sendQueue.js";
import type { Round } from "./toolRound.js";
import type { StopResult } from "./conversation.js";
import type { TurnOutcome } from "./turnStream.js";

export interface Chain {
  sendCount: number;
  round?: Round;
  local: AbortController;
  messageID?: string;
  halt?: AbortController;
  stopped?: true;
  cancelledRound?: true;
  confirmed?: Promise<TurnCancelResponse["state"] | undefined>;
  stopping?: Promise<StopResult>;
  outcome?: Promise<TurnOutcome>;
}

export interface ConversationState extends Queue {
  sendCount: number;
  ticketCount: number;
  stops: number;
  sending: Map<Promise<TurnOutcome>, AbortController>;
  needsCreation: boolean;
  pending: string[];
  documents: HeldDocuments;
  documentWork: Set<Promise<unknown>>;
  creating?: Promise<void>;
  creatingTurn?: CreatingTurn;
  storeCreation?: () => void;
  chain?: Chain;
}

export type TurnDraft = Omit<TurnRequest, "messageID" | "createsConversation">;

export interface CreatingTurn {
  settled: Promise<void>;
  settle: () => void;
}

export interface Delivery {
  messageID: string;
  creates: boolean;
  body: string;
  stored: () => void;
  ended: () => void;
}

export async function creationSettled(state: ConversationState): Promise<void> {
  await state.creatingTurn?.settled;
  await state.creating;
}

export function confirmStored(state: ConversationState): void {
  if (state.storeCreation) {
    state.storeCreation();
  } else if (state.needsCreation) {
    state.pending.splice(0);
  }
  state.needsCreation = false;
}

export function claimCreation(state: ConversationState): () => void {
  if (!state.needsCreation) {
    return () => undefined;
  }
  let settle: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  state.creatingTurn = { settled, settle };
  return settle;
}

export function storedState(): ConversationState {
  return { sendCount: 0, ticketCount: 0, stops: 0, sending: new Map(), needsCreation: false, pending: [], documents: heldDocuments(), documentWork: new Set() };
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
  const pendingCount = pending.length;
  let ended: () => void = () => undefined;
  if (ready.createsConversation) {
    state.creating = new Promise<void>((resolve) => {
      ended = resolve;
    });
  }
  const stored = () => {
    state.needsCreation = false;
    state.pending.splice(0, pendingCount);
    state.creatingTurn?.settle();
    ended();
  };
  if (ready.createsConversation) {
    state.storeCreation = stored;
  }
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
