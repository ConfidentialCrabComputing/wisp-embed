import { serializeToolOutcome } from "@wisp-embed/protocol/toolResult";
import type { AssistantDocument } from "./assistantDocument.js";
import type { StoredEntry } from "./conversations.js";
import type { ModelMessage } from "./modelStream.js";
import { servicePrompt } from "./servicePrompt.js";

function variableValue(promptVariables: Record<string, string>, name: string): string {
  if (!Object.hasOwn(promptVariables, name)) {
    return "";
  }
  return promptVariables[name] ?? "";
}

/*
 * Replays the stored entries as chat messages. An End User message is kept
 * when its Turn was answered, by text or by tool calls, or when it opens the
 * current Turn; failures are left out. A round of calls is kept only beside
 * the results that follow it, as the assistant's tool_calls and one tool
 * message per call in call order, so a call and its result are never split,
 * even when the Turn after the results failed.
 */
function replay(entries: StoredEntry[], currentTurnID: string): ModelMessage[] {
  const answered = new Set(entries.filter((entry) => entry.content.kind === "assistantMessage" || entry.content.kind === "toolCalls").map((entry) => entry.turnID));
  const messages: ModelMessage[] = [];
  for (const [index, entry] of entries.entries()) {
    const { content } = entry;
    if (content.kind === "endUserMessage" && (answered.has(entry.turnID) || entry.turnID === currentTurnID)) {
      messages.push({ role: "user", content: content.text });
    }
    if (content.kind === "assistantMessage") {
      messages.push({ role: "assistant", content: content.text });
    }
    if (content.kind === "toolCalls" && entries[index + 1]?.content.kind === "toolResults") {
      const calls = content.calls.map((call) => ({ id: call.callID, type: "function" as const, function: { name: call.name, arguments: JSON.stringify(call.arguments) } }));
      messages.push({ role: "assistant", content: content.text || null, tool_calls: calls });
    }
    if (content.kind === "toolResults" && entries[index - 1]?.content.kind === "toolCalls") {
      messages.push(...content.results.map((result) => ({ role: "tool" as const, tool_call_id: result.callID, content: serializeToolOutcome(result.outcome) })));
    }
  }
  return messages;
}

export function assembleRequest(document: AssistantDocument, promptVariables: Record<string, string>, entries: StoredEntry[], currentTurnID: string): ModelMessage[] {
  const messages: ModelMessage[] = [{ role: "system", content: `${servicePrompt}\n\n${document.prompt.template}` }];
  if (document.prompt.variables.length > 0) {
    const resolved = Object.fromEntries(document.prompt.variables.map((name) => [name, variableValue(promptVariables, name)]));
    messages.push({ role: "system", content: `Prompt Variables of this conversation, as JSON: ${JSON.stringify(resolved)}` });
  }
  return [...messages, ...replay(entries, currentTurnID)];
}
