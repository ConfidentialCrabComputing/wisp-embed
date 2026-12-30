import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import type { ConversationPage } from "@usewisp/embed-protocol/conversation";
import type { BusyOutcome, Conversation, StopResult } from "@usewisp/embed-sdk/conversation";
import type { PreparedDocument } from "@usewisp/embed-sdk/messageDocuments";
import type { TurnOutcome } from "@usewisp/embed-sdk/turnStream";
import type { Message } from "./conversationStore.js";
import type { ConversationStatus, StatusValue } from "./conversationStatus.js";

export interface ConversationSnapshot extends StatusValue {
  conversationID?: string;
  messages: readonly Message[];
  reply: string;
  isReplying: boolean;
  isInitializing: boolean;
  capabilities?: Capabilities;
}

export interface MessagePayload {
  message: string;
  role: "user" | "agent";
  turnID?: string;
}

export interface ConversationCallbacks {
  onMessage?: (payload: MessagePayload) => void;
  onStatusChange?: (payload: { status: ConversationStatus }) => void;
  onError?: (message: string, context?: unknown) => void;
}

export type ResumeOutcome = "resumed" | "empty";

export interface SendOptions {
  images?: Blob[];
  documents?: PreparedDocument[];
}

export interface ConversationControls {
  startSession: (options?: { conversationID?: string; cancelRunning?: boolean }) => string;
  resumeLatestConversation: () => Promise<ResumeOutcome>;
  endSession: (options?: { cancelRunning?: boolean }) => void;
  stop: () => Promise<StopResult>;
  sendUserMessage: (text: string, options?: SendOptions) => Promise<TurnOutcome>;
  trySendUserMessage: (text: string, options?: SendOptions) => Promise<TurnOutcome | BusyOutcome>;
  prepareDocument: (file: Blob, name: string) => Promise<PreparedDocument>;
  removeDocument: (document: PreparedDocument) => Promise<void>;
  sendContextualUpdate: (text: string) => Promise<void>;
  listConversations: (options?: { cursor?: string }) => Promise<ConversationPage>;
  deleteConversation: (conversationID: string) => Promise<void>;
  readImage: (sequence: number, position: number) => Promise<Blob>;
  getID: () => string;
  startSideConversation: (options?: { contextualUpdates?: string[] }) => Promise<Conversation>;
}

export type SessionKind = "started" | "creating" | "reopened" | "stored";

export interface Session {
  conversationID: string;
  kind: SessionKind;
  abort: AbortController;
  conversation?: Conversation;
  runningMessageID?: string;
  ready: Promise<void>;
  markReady: () => void;
  barrier?: Promise<unknown>;
  aliases: Map<string, string>;
  pending: Set<string>;
  revision: number;
  sendsInFlight: number;
  unsettledSend?: number;
  chains: SentChain[];
  updates: string[];
}

export interface SentChain {
  key: string;
  deliveries: { messageID: string; round?: string }[];
}

export const initialSnapshot: ConversationSnapshot = { status: "disconnected", messages: [], reply: "", isReplying: false, isInitializing: false };
