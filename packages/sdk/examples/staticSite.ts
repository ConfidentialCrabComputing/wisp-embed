import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";

const serviceURL = "https://api.embed.usewisp.io";
const assistantID = "<public Assistant ID>";

export function walletScope(chainID: number, address: string): string {
  return `eip155:${chainID}:${address.toLowerCase()}`;
}

export function createPageClient(warnStorageUnavailable: () => void, scope?: string): AssistantClient {
  return createAssistantClient({ serviceURL, assistantID, browserKeyScope: scope, onBrowserKeyStorageUnavailable: warnStorageUnavailable });
}

export async function ask(client: AssistantClient, text: string): Promise<string> {
  const outcome = await client.startConversation().sendMessage(text);
  if (outcome.status === "completed") {
    return outcome.text;
  }
  if (outcome.status === "limit") {
    return `The Assistant's shared budget is used up. Ask again after ${outcome.retryAt}.`;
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
