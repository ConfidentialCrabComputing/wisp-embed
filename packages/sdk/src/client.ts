import type { ClientStatus } from "./clientStatus.js";
import { conversationPageSchema, conversationPath, conversationsPath } from "@usewisp/embed-protocol/conversation";
import type { ConversationPage } from "@usewisp/embed-protocol/conversation";
import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import { readCapabilities } from "./capabilities.js";
import { createConversationContext, createConversationHandle } from "./conversation.js";
import { heldDocuments } from "./messageDocuments.js";
import { creationSettled, startedState } from "./conversationState.js";
import { createDictation } from "./dictation.js";
import type { Dictation } from "./dictation.js";
import type { Conversation } from "./conversation.js";
import type { ToolHandler } from "./toolRound.js";
import type { ChannelStatus } from "./channel.js";
import { createTransport, expectOK, parsed } from "./transport.js";
import type { TransportOptions } from "./transport.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ClientOptions extends TransportOptions {
  assistantID: string;
}

export type SessionTokenSourceKind = "signedOut" | "endUserChanged";

const sessionTokenSourceKinds: readonly string[] = ["signedOut", "endUserChanged"];

/*
 * What a getSessionToken function throws when its backend gives no Session
 * Token for the End User of this client: signedOut when nobody is signed in
 * any more, endUserChanged when another End User is signed in. The request
 * that asked for the token fails unauthenticated, with this error as its
 * cause. An unknown kind throws a RangeError.
 */
export class SessionTokenSourceError extends Error {
  readonly kind: SessionTokenSourceKind;

  constructor(kind: SessionTokenSourceKind, options?: ErrorOptions) {
    if (!sessionTokenSourceKinds.includes(kind)) {
      throw new RangeError("The kind of a SessionTokenSourceError is signedOut or endUserChanged");
    }
    super(`The Session Token source answered ${kind}`, options);
    this.name = "SessionTokenSourceError";
    this.kind = kind;
  }
}

export interface AssistantClient {
  capabilities: () => Promise<Capabilities>;
  startConversation: (options?: { contextualUpdates?: string[]; conversationID?: string }) => Conversation;
  openConversation: (conversationID: string) => Conversation;
  listConversations: (options?: { cursor?: string }) => Promise<ConversationPage>;
  deleteConversation: (conversationID: string) => Promise<void>;
  registerTool: (name: string, handler: ToolHandler) => void;
  unregisterTool: (name: string) => void;
  readonly status: ChannelStatus;
  getStatus: () => ClientStatus;
  subscribeStatus: (listener: () => void) => () => void;
  dictation: Dictation;
  close: () => void;
}

export function createAssistantClient(options: ClientOptions): AssistantClient {
  const transport = createTransport(options);
  const handlers = new Map<string, ToolHandler>();
  const context = createConversationContext(transport, options.assistantID, handlers);
  const open = (conversationID: string) => createConversationHandle(context, conversationID);
  const dictation = createDictation(transport, options.assistantID);
  return {
    capabilities: () => readCapabilities(transport, options.assistantID),
    startConversation: (start = {}) => {
      let contextualUpdates = start.contextualUpdates;
      if (contextualUpdates === undefined) {
        contextualUpdates = [];
      }
      const state = startedState(contextualUpdates);
      let conversationID: string = crypto.randomUUID();
      if (start.conversationID !== undefined) {
        conversationID = start.conversationID.toLowerCase();
      }
      if (!uuidPattern.test(conversationID) || context.conversations.has(conversationID)) {
        throw new RangeError("A started Conversation needs a new UUID");
      }
      context.conversations.set(conversationID, state);
      return open(conversationID);
    },
    openConversation: open,
    listConversations: async (listOptions = {}) => {
      let query = "";
      if (listOptions.cursor !== undefined) {
        query = `?cursor=${encodeURIComponent(listOptions.cursor)}`;
      }
      const response = await expectOK(await transport.send(`${conversationsPath(options.assistantID)}${query}`, { method: "GET" }), 200);
      return parsed(response, conversationPageSchema);
    },
    deleteConversation: async (conversationID) => {
      const state = context.conversations.get(conversationID.toLowerCase());
      if (state) {
        state.needsCreation = false;
        await creationSettled(state);
      }
      await expectOK(await transport.send(conversationPath(options.assistantID, conversationID), { method: "DELETE" }), 204);
      if (state) {
        state.documents = heldDocuments();
      }
    },
    registerTool: (name, handler) => {
      handlers.set(name, handler);
    },
    unregisterTool: (name) => {
      handlers.delete(name);
    },
    getStatus: () => transport.statusFeed.get(),
    subscribeStatus: (listener) => transport.statusFeed.subscribe(listener),
    get status() {
      return transport.status();
    },
    dictation,
    close: () => {
      dictation.close();
      transport.close();
    },
  };
}
