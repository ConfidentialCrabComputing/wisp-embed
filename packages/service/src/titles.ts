import type pg from "pg";
import { setGeneratedTitle } from "./conversations.js";
import type { ConversationScope } from "./entryCodec.js";
import { streamModel } from "./modelStream.js";
import type { ModelCall, ModelMessage } from "./modelStream.js";

export const titlePrompt = `Name the conversation that starts with the exchange below.
Reply with the name only: 3 to 6 words, in the language of the exchange, no quotes, no trailing punctuation.`;
const titleTimeoutMs = 30_000;
const maxOpeningCharacters = 2_000;
const maxReplyCharacters = 400;
const maxTitleCharacters = 80;
const maxProvisionalCharacters = 60;

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

function truncated(text: string, maxCharacters: number): string {
  return Array.from(text).slice(0, maxCharacters).join("");
}

export function provisionalTitle(message: string): string {
  return truncated(firstLine(message), maxProvisionalCharacters);
}

export function bareTitle(reply: string): string {
  return truncated(firstLine(reply).replace(/^[\s"'`«“”]+/u, "").replace(/[\s"'`»“”.!?…:;,]+$/u, ""), maxTitleCharacters);
}

/*
 * Names a Conversation after its first completed exchange, in the background:
 * a short model call through the same pinned providers, bounded in time and
 * size. The provisional title stays when the call fails, answers nothing or
 * answers too much, and a title already replaced or a deleted Conversation is
 * left alone.
 */
export async function titleConversation(
  pool: pg.Pool,
  scope: ConversationScope,
  conversationID: string,
  call: ModelCall,
  exchange: { question: string; answer: string },
): Promise<void> {
  try {
    let reply = "";
    const opening = `User: ${truncated(exchange.question, maxOpeningCharacters)}\nAssistant: ${truncated(exchange.answer, maxOpeningCharacters)}`;
    const messages: ModelMessage[] = [
      { role: "system", content: titlePrompt },
      { role: "user", content: opening },
    ];
    for await (const delta of streamModel(call, { messages, tools: [], toolsDisabled: false }, AbortSignal.timeout(titleTimeoutMs))) {
      reply += delta;
      if (reply.length > maxReplyCharacters) {
        return;
      }
    }
    const title = bareTitle(reply);
    if (title) {
      await setGeneratedTitle(pool, scope, conversationID, title);
    }
  } catch {
    return;
  }
}
