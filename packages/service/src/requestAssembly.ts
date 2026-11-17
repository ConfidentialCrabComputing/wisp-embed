import type { AssistantDocument } from "./assistantDocument.js";
import type { StoredEntry } from "./conversations.js";
import type { ModelMessage } from "./modelStream.js";

function variableValue(promptVariables: Record<string, string>, name: string): string {
  if (!Object.hasOwn(promptVariables, name)) {
    return "";
  }
  return promptVariables[name] ?? "";
}

function completedExchanges(history: StoredEntry[]): ModelMessage[] {
  const answered = new Set(history.filter((entry) => entry.content.kind === "assistantMessage").map((entry) => entry.turnID));
  const messages: ModelMessage[] = [];
  for (const entry of history) {
    if (!answered.has(entry.turnID) || entry.content.kind === "turnFailed") {
      continue;
    }
    let role: ModelMessage["role"] = "user";
    if (entry.content.kind === "assistantMessage") {
      role = "assistant";
    }
    messages.push({ role, content: entry.content.text });
  }
  return messages;
}

export function assembleRequest(document: AssistantDocument, promptVariables: Record<string, string>, history: StoredEntry[], text: string): ModelMessage[] {
  const messages: ModelMessage[] = [{ role: "system", content: document.prompt.template }];
  if (document.prompt.variables.length > 0) {
    const resolved = Object.fromEntries(document.prompt.variables.map((name) => [name, variableValue(promptVariables, name)]));
    messages.push({ role: "system", content: `Prompt Variables of this conversation, as JSON: ${JSON.stringify(resolved)}` });
  }
  return [...messages, ...completedExchanges(history), { role: "user", content: text }];
}
