import { maxToolResultBytes, serializeToolOutcome } from "@wisp-embed/protocol/toolResult";
import type { ToolOutcome } from "@wisp-embed/protocol/toolResult";
import type { AssistantDocument } from "./assistantDocument.js";
import { fittingHistoryStart, nextHistoryStart } from "./contextWindow.js";
import type { ContextBudget } from "./contextWindow.js";
import type { StoredContextualUpdate, StoredEntry } from "./conversations.js";
import { wireTools } from "./modelStream.js";
import type { ModelMessage } from "./modelStream.js";
import { servicePrompt } from "./servicePrompt.js";
import type { ConversationSnapshot } from "./turnStore.js";
import { frameThirdParty, sanitizeUntrustedText } from "./untrustedText.js";

interface ReplayedMessage {
  sequence: number;
  fromEndUser: boolean;
  message: ModelMessage;
}

export interface AssembledRequest {
  messages: ModelMessage[];
  historyStart: number;
  shorterStart: number | undefined;
}

const requestFramingBytes = 512;
const cutSlackBytes = 16;
const encoder = new TextEncoder();

function serializedBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).byteLength + 1;
}

function utcSecond(time: string): string {
  return `${time.slice(0, 19)}Z`;
}

function timeMarker(time: string): string {
  return `[${utcSecond(time)}]`;
}

function sanitizedJSON(value: unknown): unknown {
  if (typeof value === "string") {
    return sanitizeUntrustedText(value);
  }
  if (Array.isArray(value)) {
    return value.map(sanitizedJSON);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [sanitizeUntrustedText(key), sanitizedJSON(item)]));
  }
  return value;
}

function variableValue(promptVariables: Record<string, string>, name: string): string {
  if (!Object.hasOwn(promptVariables, name)) {
    return "";
  }
  return promptVariables[name] ?? "";
}

/*
 * Sanitizes the result of a cut outcome, which is the opening of its result
 * already serialized as JSON, so a character can hide in it as an escape:
 * every \uXXXX escape is decoded and \b, \f and \r are removed, two
 * backslashes being one escape, before the text is sanitized. Serialization
 * writes \uXXXX only for control characters and lone surrogates, so a real
 * cut loses nothing the model needs.
 */
function sanitizedCutResult(serialized: string): string {
  const decoded = serialized.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (escape: string, body: string) => {
    if (body.length === 5) {
      return String.fromCharCode(Number.parseInt(body.slice(1), 16));
    }
    if (/^[bfr]$/.test(body)) {
      return "";
    }
    return escape;
  });
  return sanitizeUntrustedText(decoded);
}

/*
 * The outcome as the model reads it, without its note and sanitized. A result
 * counts as cut only when it carries the cut note and fills the 32 KB within
 * a few bytes, as every cut does, so a note a browser adds to a short result
 * does not make its text read as escapes.
 */
function modelVisibleOutcome(outcome: ToolOutcome): ToolOutcome {
  const { note, ...rest } = outcome;
  const cut = note !== undefined && encoder.encode(JSON.stringify(outcome)).byteLength > maxToolResultBytes - cutSlackBytes;
  if (cut && rest.status === "ok" && typeof rest.result === "string") {
    return { ...rest, result: sanitizedCutResult(rest.result) };
  }
  return sanitizedJSON(rest) as ToolOutcome;
}

function toolContent(time: string, outcome: ToolOutcome): string {
  const { note } = outcome;
  const parts = [timeMarker(time), frameThirdParty(serializeToolOutcome(modelVisibleOutcome(outcome)))];
  if (note) {
    parts.push(note);
  }
  return parts.join("\n");
}

function contextualUpdateBlock(update: StoredContextualUpdate): string {
  return `${timeMarker(update.createdAt)} Update from the End User's browser:\n${frameThirdParty(update.text)}`;
}

/*
 * The per-request block, never stored: the current time, the Prompt Variable
 * values of the Session Token this Turn was sent with, and the latest
 * Contextual Updates as third-party data. Every value is sanitized so none
 * can close the block or forge a frame.
 */
function tailBlock(contextualUpdates: StoredContextualUpdate[], document: AssistantDocument, promptVariables: Record<string, string>, now: Date): ModelMessage {
  const parts = [`Current time: ${utcSecond(now.toISOString())}`];
  if (document.prompt.variables.length > 0) {
    const resolved = Object.fromEntries(document.prompt.variables.map((name) => [name, sanitizeUntrustedText(variableValue(promptVariables, name))]));
    parts.push(`Prompt Variables of this conversation, as JSON: ${JSON.stringify(resolved)}`);
  }
  parts.push(...contextualUpdates.map(contextualUpdateBlock));
  return { role: "user", content: `<system-reminder>\n${parts.join("\n\n")}\n</system-reminder>` };
}

/*
 * Replays the stored entries as chat messages, every stored body sanitized,
 * End User messages and results starting with their stored time; answers
 * carry none, since the model copies a time it reads in its own turns. An
 * End User message is kept when its Turn was answered, by text or by tool
 * calls, or when it opens the current Turn; failures are left out. A round
 * of calls is kept only beside the results that follow it, as the
 * assistant's tool_calls and one tool message per call in call order, each
 * result framed as third-party data with its strings sanitized before it is
 * serialized and the service's cut note outside the frame, so a call and its
 * result are never split, even when the Turn after the results failed.
 */
function replay(entries: StoredEntry[], currentTurnID: string): ReplayedMessage[] {
  const answered = new Set(entries.filter((entry) => entry.content.kind === "assistantMessage" || entry.content.kind === "toolCalls").map((entry) => entry.turnID));
  const replayed: ReplayedMessage[] = [];
  for (const [index, entry] of entries.entries()) {
    const { content, createdAt, sequence } = entry;
    if (content.kind === "endUserMessage" && (answered.has(entry.turnID) || entry.turnID === currentTurnID)) {
      replayed.push({ sequence, fromEndUser: true, message: { role: "user", content: `${timeMarker(createdAt)} ${sanitizeUntrustedText(content.text)}` } });
    }
    if (content.kind === "assistantMessage") {
      replayed.push({ sequence, fromEndUser: false, message: { role: "assistant", content: sanitizeUntrustedText(content.text) } });
    }
    if (content.kind === "toolCalls" && entries[index + 1]?.content.kind === "toolResults") {
      const calls = content.calls.map((call) => ({ id: call.callID, type: "function" as const, function: { name: call.name, arguments: JSON.stringify(call.arguments) } }));
      replayed.push({ sequence, fromEndUser: false, message: { role: "assistant", content: sanitizeUntrustedText(content.text) || null, tool_calls: calls } });
    }
    if (content.kind === "toolResults" && entries[index - 1]?.content.kind === "toolCalls") {
      for (const result of content.results) {
        replayed.push({ sequence, fromEndUser: false, message: { role: "tool", tool_call_id: result.callID, content: toolContent(createdAt, result.outcome) } });
      }
    }
  }
  return replayed;
}

/*
 * Builds the model request from the Conversation's snapshot. The prefix (the
 * service prompt, the Assistant's unexpanded template and, in the request's
 * tools, its Client Tools in stored order) is the same bytes for every End
 * User of the Assistant. The transcript follows from the history start, which
 * is kept while the estimated request fits the model's context and otherwise
 * moved forward by halves; the tail block goes right after the latest End
 * User message, before the tool rounds that answer it. Answers undefined when
 * even the current exchange does not fit; shorterStart is the next step a
 * recognized context overflow moves to.
 */
export function assembleRequest(snapshot: ConversationSnapshot, document: AssistantDocument, promptVariables: Record<string, string>, now: Date, budget: ContextBudget): AssembledRequest | undefined {
  const system: ModelMessage = { role: "system", content: `${servicePrompt}\n\n${document.prompt.template}` };
  const tail = tailBlock(snapshot.contextualUpdates, document, promptVariables, now);
  const transcript = replay(snapshot.entries, snapshot.turnID);
  const units = transcript.map((replayed) => ({ sequence: replayed.sequence, bytes: serializedBytes(replayed.message), boundary: replayed.fromEndUser }));
  const fixedBytes = serializedBytes(system) + serializedBytes(tail) + serializedBytes(wireTools(document.clientTools)) + requestFramingBytes;
  const historyStart = fittingHistoryStart(units, fixedBytes, budget, snapshot.historyStart);
  if (historyStart === undefined) {
    return undefined;
  }
  const kept = transcript.filter((replayed) => replayed.sequence >= historyStart);
  const messages = kept.map((replayed) => replayed.message);
  messages.splice(kept.findLastIndex((replayed) => replayed.fromEndUser) + 1, 0, tail);
  return { messages: [system, ...messages], historyStart, shorterStart: nextHistoryStart(units, historyStart) };
}
