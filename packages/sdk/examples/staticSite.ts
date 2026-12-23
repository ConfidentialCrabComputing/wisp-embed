import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { Conversation } from "@usewisp/embed-sdk/conversation";
import { RequestFailed } from "@usewisp/embed-sdk/transport";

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
  if (outcome.status === "limit" && (outcome.scope === "organizationMonth" || outcome.scope.startsWith("assistant"))) {
    return `The shared budget is used up for every visitor. Ask again after ${new Date(outcome.retryAt).toLocaleString()}.`;
  }
  if (outcome.status === "limit") {
    return `You reached a limit. Ask again after ${new Date(outcome.retryAt).toLocaleString()}.`;
  }
  if (outcome.retryAt) {
    return `The message failed: ${outcome.code ?? outcome.reason}. Ask again after ${new Date(outcome.retryAt).toLocaleString()}.`;
  }
  return `The message failed: ${outcome.code ?? outcome.reason}.`;
}

export async function deleteHistory(client: AssistantClient): Promise<void> {
  const tried = new Set<string>();
  let fresh = (await client.listConversations()).conversations.filter((conversation) => !tried.has(conversation.conversationID));
  while (fresh.length > 0) {
    for (const conversation of fresh) {
      tried.add(conversation.conversationID);
      await client.deleteConversation(conversation.conversationID).catch((error: unknown) => {
        if (!(error instanceof RequestFailed && error.code === "conversationNotFound")) {
          throw error;
        }
      });
    }
    fresh = (await client.listConversations()).conversations.filter((conversation) => !tried.has(conversation.conversationID));
  }
}
