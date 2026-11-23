import { conversationPageSchema, conversationPath, conversationsPath } from "@wisp-embed/protocol/conversation";
import type { ConversationPage } from "@wisp-embed/protocol/conversation";
import type { Capabilities } from "@wisp-embed/protocol/capabilities";
import { readCapabilities } from "./capabilities.js";
import { createConversationContext, createConversationHandle } from "./conversation.js";
import { startedState } from "./conversationState.js";
import { createDictation } from "./dictation.js";
import type { Dictation } from "./dictation.js";
import type { Conversation } from "./conversation.js";
import type { ToolHandler } from "./toolRound.js";
import type { ChannelStatus } from "./channel.js";
import { createTransport, expectOK, parsed } from "./transport.js";
import type { TransportOptions } from "./transport.js";

export interface ClientOptions extends TransportOptions {
  assistantID: string;
}

export interface AssistantClient {
  capabilities: () => Promise<Capabilities>;
  startConversation: (options?: { contextualUpdates?: string[] }) => Conversation;
  openConversation: (conversationID: string) => Conversation;
  listConversations: (options?: { cursor?: string }) => Promise<ConversationPage>;
  deleteConversation: (conversationID: string) => Promise<void>;
  registerTool: (name: string, handler: ToolHandler) => void;
  unregisterTool: (name: string) => void;
  readonly status: ChannelStatus;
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
      const conversationID = crypto.randomUUID();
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
        await state.creating;
      }
      await expectOK(await transport.send(conversationPath(options.assistantID, conversationID), { method: "DELETE" }), 204);
    },
    registerTool: (name, handler) => {
      handlers.set(name, handler);
    },
    unregisterTool: (name) => {
      handlers.delete(name);
    },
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
