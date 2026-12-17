import { cutNote, resultBytesPerCall, serializeToolOutcome } from "@usewisp/embed-protocol/toolResult";
import type { ToolOutcome } from "@usewisp/embed-protocol/toolResult";
import type { AssistantDocument } from "./assistantDocument.js";
import { estimatedTokens, fittingHistoryStart, imageWeight, nextHistoryStart } from "./contextWindow.js";
import type { ContextBudget } from "./contextWindow.js";
import type { StoredContextualUpdate, StoredEntry } from "./conversations.js";
import { documentBudget, documentText, messageBudgets } from "./documentAssembly.js";
import { describedDocuments } from "./documentStore.js";
import type { StoredDocumentRecord } from "./documentStore.js";
import { describedImages } from "./entryCodec.js";
import type { StoredImage } from "./entryCodec.js";
import type { KnowledgePassage } from "./knowledgeCache.js";
import { dataURLPrefix } from "./imageCheck.js";
import { wireTools } from "./modelRequest.js";
import type { ModelMessage, UserContentPart } from "./modelRequest.js";
import { servicePrompt } from "./servicePrompt.js";
import type { ConversationSnapshot } from "./turnStore.js";
import { frameThirdParty, sanitizeUntrustedText, thirdPartyClosing, thirdPartyOpening } from "./untrustedText.js";

interface ReplayedMessage {
  sequence: number;
  fromEndUser: boolean;
  message: ModelMessage;
  weight: number;
}

export interface AssembledRequest {
  messages: ModelMessage[];
  historyStart: number;
  shorterStart: number | undefined;
  passageCount: number;
  estimatedTokens: number;
  documentScale: number;
  carriesDocuments: boolean;
}

interface MessageDocuments {
  records: Map<number, StoredDocumentRecord[]>;
  bytes: Map<number, number>;
}

const bytesPerToken = 3;

const requestFramingBytes = 512;
const cutSlackBytes = 16;
const chainTimeMaxMs = 5 * 60_000;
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
 * Answers whether a result was cut: it carries the cut note and fills its
 * share of the round (maxBytes) within a few bytes, as every cut does, so a
 * note a browser adds to a short result neither makes its text read as
 * escapes nor reaches the model.
 */
function wasCut(outcome: ToolOutcome, maxBytes: number): boolean {
  return outcome.note !== undefined && encoder.encode(JSON.stringify(outcome)).byteLength > maxBytes - cutSlackBytes;
}

function modelVisibleOutcome(outcome: ToolOutcome, cut: boolean): ToolOutcome {
  const { note: _note, ...rest } = outcome;
  if (cut && rest.status === "ok" && typeof rest.result === "string") {
    return { ...rest, result: sanitizedCutResult(rest.result) };
  }
  return sanitizedJSON(rest) as ToolOutcome;
}

function toolContent(time: string, outcome: ToolOutcome, maxBytes: number): string {
  const cut = wasCut(outcome, maxBytes);
  const parts = [timeMarker(time), frameThirdParty(serializeToolOutcome(modelVisibleOutcome(outcome, cut)))];
  if (cut) {
    parts.push(cutNote(maxBytes));
  }
  return parts.join("\n");
}

export function answeredTurns(entries: StoredEntry[]): Set<string> {
  return new Set(entries.filter((entry) => entry.content.kind === "assistantMessage" || entry.content.kind === "toolCalls").map((entry) => entry.turnID));
}

export function isReplayedMessage(entry: StoredEntry, answered: Set<string>, currentTurnID: string): boolean {
  return entry.content.kind === "endUserMessage" && (answered.has(entry.turnID) || entry.turnID === currentTurnID);
}

function imageNote(count: number, time: string): string {
  if (count === 1) {
    return `[An image attached at ${utcSecond(time)} is no longer shown.]`;
  }
  return `[${count} images attached at ${utcSecond(time)} are no longer shown.]`;
}

function documentNote(count: number, time: string): string {
  if (count === 1) {
    return `[A document attached at ${utcSecond(time)} is no longer shown.]`;
  }
  return `[${count} documents attached at ${utcSecond(time)} are no longer shown.]`;
}

function framedImage(url: string): UserContentPart[] {
  return [
    { type: "text", text: thirdPartyOpening },
    { type: "image_url", image_url: { url } },
    { type: "text", text: thirdPartyClosing },
  ];
}

/*
 * An End User message as the model reads it: its time and sanitized text,
 * its documents, or, for documents not loaded, one service note with their
 * time, then each shown image as a data URL between the parts of a
 * third-party frame, or, for images not shown, one service note with their
 * time. Its weight counts an image by its pixel size, not by its encoded
 * bytes.
 */
function endUserMessage(entry: StoredEntry, text: string, shown: StoredImage[] | undefined, documents: StoredDocumentRecord[] | undefined, documentBytes: number): { message: ModelMessage; weight: number } {
  let opening = `${timeMarker(entry.createdAt)} ${sanitizeUntrustedText(text)}`;
  const attached = describedDocuments(entry).length;
  if (documents && documents.length > 0) {
    opening = `${opening}\n\n${documentText(documents, documentBytes)}`;
  } else if (attached > 0) {
    opening = `${opening}\n${documentNote(attached, entry.createdAt)}`;
  }
  const described = describedImages(entry.content);
  if (described.length > 0 && shown) {
    const placeholders: ModelMessage = { role: "user", content: [{ type: "text", text: opening }, ...described.flatMap(() => framedImage(""))] };
    const parts = shown.flatMap((image) => framedImage(`${dataURLPrefix(image.mediaType)}${image.bytes.toString("base64")}`));
    const weight = serializedBytes(placeholders) + described.reduce((total, image) => total + imageWeight(image.width, image.height), 0);
    return { message: { role: "user", content: [{ type: "text", text: opening }, ...parts] }, weight };
  }
  let content = opening;
  if (described.length > 0) {
    content = `${opening}\n${imageNote(described.length, entry.createdAt)}`;
  }
  const message: ModelMessage = { role: "user", content };
  return { message, weight: serializedBytes(message) };
}

function referenceBlock(passages: KnowledgePassage[]): string {
  const body = passages.map((passage, index) => `[${index + 1}] ${[passage.fileName, ...passage.headingPath].join(" > ")}\n${passage.text}`).join("\n\n");
  return `Reference material from the business's Knowledge Base, best match first:\n${frameThirdParty(body)}`;
}

function contextualUpdateBlock(update: StoredContextualUpdate): string {
  return `${timeMarker(update.createdAt)} Update from the End User's browser:\n${frameThirdParty(update.text)}`;
}

/*
 * The per-request block, never stored: the current time, which a tool chain
 * takes from the End User message that opens it, so that a provider can
 * cache the chain's earlier rounds, while that message is less than five
 * minutes old and no Contextual Update is newer, the Prompt Variable
 * values of the Session Token this Turn was sent with, the Knowledge Base
 * passages retrieved for it, labelled with their file and heading path, in
 * one third-party frame, and the latest Contextual Updates as third-party
 * data. Every value is sanitized so none can close the block or forge a
 * frame.
 */
function tailBlock(contextualUpdates: StoredContextualUpdate[], document: AssistantDocument, promptVariables: Record<string, string>, currentTime: string, passages: KnowledgePassage[]): ModelMessage {
  const parts = [`Current time: ${utcSecond(currentTime)}`];
  if (document.prompt.variables.length > 0) {
    const resolved = Object.fromEntries(document.prompt.variables.map((name) => [name, sanitizeUntrustedText(variableValue(promptVariables, name))]));
    parts.push(`Prompt Variables of this conversation, as JSON: ${JSON.stringify(resolved)}`);
  }
  if (passages.length > 0) {
    parts.push(referenceBlock(passages));
  }
  parts.push(...contextualUpdates.map(contextualUpdateBlock));
  return { role: "user", content: `<system-reminder>\n${parts.join("\n\n")}\n</system-reminder>` };
}

/*
 * Replays the stored entries as chat messages, every stored body sanitized,
 * End User messages (with their images, or notes for those not shown) and
 * results starting with their stored time; answers carry none, since the
 * model copies a time it reads in its own turns. An End User message is
 * kept when its Turn was answered, by text or by tool calls, or when it
 * opens the current Turn; failures are left out. A round of calls is kept
 * only beside the results that follow it, as the assistant's tool_calls and
 * one tool message per call in call order, each result framed as third-party
 * data with its strings sanitized before it is serialized and the service's
 * cut note outside the frame, so a call and its result are never split, even
 * when the Turn after the results failed.
 */
function replay(entries: StoredEntry[], currentTurnID: string, images: Map<number, StoredImage[]>, documents: MessageDocuments): ReplayedMessage[] {
  const answered = answeredTurns(entries);
  const replayed: ReplayedMessage[] = [];
  const push = (sequence: number, fromEndUser: boolean, message: ModelMessage) => replayed.push({ sequence, fromEndUser, message, weight: serializedBytes(message) });
  for (const [index, entry] of entries.entries()) {
    const { content, createdAt, sequence } = entry;
    if (content.kind === "endUserMessage" && isReplayedMessage(entry, answered, currentTurnID)) {
      replayed.push({ sequence, fromEndUser: true, ...endUserMessage(entry, content.text, images.get(sequence), documents.records.get(sequence), documents.bytes.get(sequence) ?? 0) });
    }
    if (content.kind === "assistantMessage") {
      push(sequence, false, { role: "assistant", content: sanitizeUntrustedText(content.text) });
    }
    if (content.kind === "toolCalls" && entries[index + 1]?.content.kind === "toolResults") {
      const calls = content.calls.map((call) => ({ id: call.callID, type: "function" as const, function: { name: call.name, arguments: JSON.stringify(call.arguments) } }));
      push(sequence, false, { role: "assistant", content: sanitizeUntrustedText(content.text) || null, tool_calls: calls });
    }
    if (content.kind === "toolResults" && entries[index - 1]?.content.kind === "toolCalls") {
      const share = resultBytesPerCall(content.results.length);
      for (const result of content.results) {
        push(sequence, false, { role: "tool", tool_call_id: result.callID, content: toolContent(createdAt, result.outcome, share) });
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
 * User message, before the tool rounds that answer it. Retrieved passages
 * count in the tail; when even the current exchange does not fit with them,
 * the lowest-ranked ones are dropped one by one before the request is given
 * up. The current message's documents get the bytes left once the prefix,
 * the tail with all passages and the current messages are counted; older
 * messages' documents share, newest first, what the history from the stored
 * start and the newer documents leave. Both are times documentScale, with at
 * most 2 MB of documents in the whole request. Answers
 * undefined when the current exchange does not fit without any passage;
 * shorterStart is the next step a recognized context overflow moves to.
 */
export function assembleRequest(
  snapshot: ConversationSnapshot,
  document: AssistantDocument,
  promptVariables: Record<string, string>,
  now: Date,
  budget: ContextBudget,
  passages: KnowledgePassage[] = [],
  documentScale = 1,
): AssembledRequest | undefined {
  const system: ModelMessage = { role: "system", content: `${servicePrompt}\n\n${document.prompt.template}` };
  const prefixBytes = serializedBytes(system) + serializedBytes(wireTools(document.clientTools)) + requestFramingBytes;
  const bare = replay(snapshot.entries, snapshot.turnID, snapshot.images, { records: new Map(), bytes: new Map() });
  const openingIndex = bare.findLastIndex((replayed) => replayed.fromEndUser);
  const currentIndex = Math.max(0, openingIndex);
  const current = bare.slice(currentIndex);
  const openingSequence = bare[openingIndex]?.sequence;
  const openingTime = snapshot.entries.find((entry) => entry.sequence === openingSequence)?.createdAt;
  let currentTime = now.toISOString();
  if (openingTime && now.getTime() - Date.parse(openingTime) < chainTimeMaxMs && snapshot.contextualUpdates.every((update) => update.createdAt <= openingTime)) {
    currentTime = openingTime;
  }
  const fullTail = tailBlock(snapshot.contextualUpdates, document, promptVariables, currentTime, passages);
  const usedBytes = prefixBytes + serializedBytes(fullTail) + current.reduce((total, replayed) => total + replayed.weight, 0);
  const historyBytes = bare
    .slice(0, currentIndex)
    .filter((replayed) => replayed.sequence >= snapshot.historyStart)
    .reduce((total, replayed) => total + replayed.weight, 0);
  const windowBytes = (budget.contextTokens - budget.outputTokens) * bytesPerToken;
  const currentSequence = current[0]?.sequence;
  const currentBudget = { sequence: currentSequence, bytes: documentBudget(windowBytes, usedBytes, documentScale) };
  const documents = { records: snapshot.documents, bytes: messageBudgets(snapshot.documents, currentBudget, documentBudget(windowBytes, usedBytes + historyBytes, documentScale)) };
  const transcript = replay(snapshot.entries, snapshot.turnID, snapshot.images, documents);
  const units = transcript.map((replayed) => ({ sequence: replayed.sequence, bytes: replayed.weight, boundary: replayed.fromEndUser }));
  const carriesDocuments = currentSequence !== undefined && (snapshot.documents.get(currentSequence)?.length ?? 0) > 0;
  for (let passageCount = passages.length; passageCount >= 0; passageCount -= 1) {
    const tail = tailBlock(snapshot.contextualUpdates, document, promptVariables, currentTime, passages.slice(0, passageCount));
    const fixedBytes = prefixBytes + serializedBytes(tail);
    const historyStart = fittingHistoryStart(units, fixedBytes, budget, snapshot.historyStart);
    if (historyStart !== undefined) {
      const kept = transcript.filter((replayed) => replayed.sequence >= historyStart);
      const messages = kept.map((replayed) => replayed.message);
      messages.splice(kept.findLastIndex((replayed) => replayed.fromEndUser) + 1, 0, tail);
      const weight = kept.reduce((total, replayed) => total + replayed.weight, fixedBytes);
      return { messages: [system, ...messages], historyStart, shorterStart: nextHistoryStart(units, historyStart), passageCount, estimatedTokens: estimatedTokens(weight), documentScale, carriesDocuments };
    }
  }
  return undefined;
}
