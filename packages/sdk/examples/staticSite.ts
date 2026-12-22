import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { Conversation } from "@usewisp/embed-sdk/conversation";

const serviceURL = "https://api.embed.usewisp.io";
const assistantID = "<public Assistant ID>";

export function walletScope(chainID: number, address: string): string {
  return `eip155:${chainID}:${address.toLowerCase()}`;
}

export function createPageClient(warnStorageUnavailable: () => void, scope?: string): AssistantClient {
  return createAssistantClient({ serviceURL, assistantID, browserKeyScope: scope, onBrowserKeyStorageUnavailable: warnStorageUnavailable });
}

export async function ask(conversation: Conversation, text: string): Promise<string> {
  const outcome = await conversation.sendMessage(text);
  if (outcome.status === "completed") {
    return outcome.text;
  }
  if (outcome.status === "limit" && outcome.scope.startsWith("assistant")) {
    return `The Assistant's shared budget is used up. Ask again after ${outcome.retryAt}.`;
  }
  if (outcome.status === "limit") {
    return `You reached a limit. Ask again after ${outcome.retryAt}.`;
  }
  return `The message failed: ${outcome.code ?? outcome.reason}.`;
}

export async function deleteHistory(client: AssistantClient): Promise<void> {
  let page = await client.listConversations();
  while (page.conversations.length > 0) {
    for (const conversation of page.conversations) {
      await client.deleteConversation(conversation.conversationID);
    }
    page = await client.listConversations();
  }
}
