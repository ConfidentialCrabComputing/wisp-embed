import { conversationPageSchema, conversationPath, conversationsPath, createdConversationSchema } from "@wisp-embed/protocol/conversation";
import type { ConversationPage } from "@wisp-embed/protocol/conversation";
import { createConversationHandle } from "./conversation.js";
import type { Conversation } from "./conversation.js";
import type { ToolHandler } from "./toolRound.js";
import { createTransport, expectOK, parsed } from "./transport.js";
import type { TransportOptions } from "./transport.js";

export interface ClientOptions extends TransportOptions {
  assistantID: string;
}

export interface AssistantClient {
  createConversation: () => Promise<Conversation>;
  openConversation: (conversationID: string) => Conversation;
  listConversations: (options?: { cursor?: string }) => Promise<ConversationPage>;
  deleteConversation: (conversationID: string) => Promise<void>;
  registerTool: (name: string, handler: ToolHandler) => void;
  unregisterTool: (name: string) => void;
  close: () => void;
}

export function createAssistantClient(options: ClientOptions): AssistantClient {
  const transport = createTransport(options);
  const handlers = new Map<string, ToolHandler>();
  const context = { transport, assistantID: options.assistantID, handlers, sendQueues: new Map<string, Promise<unknown>>() };
  const open = (conversationID: string) => createConversationHandle(context, conversationID);
  return {
    createConversation: async () => {
      const response = await expectOK(await transport.send(conversationsPath(options.assistantID), { method: "POST" }), 201);
      return open((await parsed(response, createdConversationSchema)).conversationID);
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
      await expectOK(await transport.send(conversationPath(options.assistantID, conversationID), { method: "DELETE" }), 204);
    },
    registerTool: (name, handler) => {
      handlers.set(name, handler);
    },
    unregisterTool: (name) => {
      handlers.delete(name);
    },
    close: transport.close,
  };
}
