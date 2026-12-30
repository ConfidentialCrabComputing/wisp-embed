import type { DocumentDescription } from "@usewisp/embed-protocol/document";
import type { ConversationRecord, Entry } from "@usewisp/embed-protocol/conversation";
import type { SentChain, Session } from "./conversationTypes.js";
import type { ToolOutcome } from "@usewisp/embed-protocol/toolResult";
import type { ModelFailureDetail, ToolCall, ToolResult } from "@usewisp/embed-protocol/turn";

export interface MessageImage {
  mediaType: string;
  byteLength: number;
  sequence?: number;
  position: number;
}

export interface ToolCard {
  callID: string;
  name: string;
  arguments: ToolCall["arguments"];
  problem?: ToolCall["problem"];
  outcome?: ToolOutcome;
}

export type MessageSource = "history" | "currentClient";

export interface Stamp {
  key: string;
  source: MessageSource;
  turnID?: string;
  messageID?: string;
  createdAt?: string;
}

export type Message =
  | (Stamp & { role: "user"; text: string; images: MessageImage[]; documents: DocumentDescription[] })
  | (Stamp & { role: "assistant"; text: string; failure?: string; failureDetail?: ModelFailureDetail })
  | (Stamp & { role: "tools"; text: string; calls: ToolCard[]; outstanding: boolean });

export type ToolsMessage = Extract<Message, { role: "tools" }>;

export function failedAnswer(stamp: Stamp, text: string, failure: string, detail: ModelFailureDetail | undefined): Message {
  const message: Message = { ...stamp, role: "assistant", text, failure };
  if (detail) {
    message.failureDetail = detail;
  }
  return message;
}

export function answerKey(messageKey: string): string {
  return `${messageKey}:answer`;
}

export function callsKey(turnID: string): string {
  return `turn:${turnID}:calls`;
}

function stampOf(entry: Entry, key: string, aliases: ReadonlyMap<string, string>): Stamp {
  let source: MessageSource = "history";
  if (aliases.has(entry.messageID ?? "")) {
    source = "currentClient";
  }
  return { key, source, turnID: entry.turnID, messageID: entry.messageID, createdAt: entry.createdAt };
}

function messageKey(entry: Entry, aliases: ReadonlyMap<string, string>, legacy: string): string {
  const alias = aliases.get(entry.messageID ?? "");
  if (alias) {
    return alias;
  }
  if (entry.messageID) {
    return `message:${entry.messageID}`;
  }
  return legacy;
}

export function cardsOf(calls: ToolCall[]): ToolCard[] {
  return calls.map((call) => ({ callID: call.callID, name: call.name, arguments: call.arguments, problem: call.problem }));
}

function answers(message: ToolsMessage, results: ToolResult[]): boolean {
  const callIDs = new Set(results.map((result) => result.callID));
  return callIDs.size === message.calls.length && message.calls.every((card) => callIDs.has(card.callID));
}

export function withResults(message: ToolsMessage, results: ToolResult[]): ToolsMessage {
  const byID = new Map(results.map((result) => [result.callID, result.outcome]));
  if (!answers(message, results)) {
    return message;
  }
  return { ...message, outstanding: false, calls: message.calls.map((card) => ({ ...card, outcome: byID.get(card.callID) })) };
}

function messageOf(entry: Entry, aliases: ReadonlyMap<string, string>): Message | undefined {
  if (entry.kind === "endUserMessage") {
    const images = (entry.images ?? []).map((image, position) => ({ mediaType: image.mediaType, byteLength: image.byteLength, sequence: entry.sequence, position }));
    return { ...stampOf(entry, messageKey(entry, aliases, `entry:${entry.sequence}`), aliases), role: "user", text: entry.text, images, documents: entry.documents ?? [] };
  }
  if (entry.kind === "assistantMessage") {
    return { ...stampOf(entry, answerKey(messageKey(entry, aliases, `turn:${entry.turnID}`)), aliases), role: "assistant", text: entry.text };
  }
  if (entry.kind === "turnFailed") {
    return failedAnswer(stampOf(entry, answerKey(messageKey(entry, aliases, `turn:${entry.turnID}`)), aliases), entry.partialText ?? "", entry.reason, entry.detail);
  }
  if (entry.kind === "toolCalls") {
    return { ...stampOf(entry, callsKey(entry.turnID), aliases), role: "tools", text: entry.text, calls: cardsOf(entry.calls), outstanding: entry.outstanding };
  }
  return undefined;
}

/*
 * Rebuilds the messages of a stored Conversation in order. Results are stored
 * by the Turn after the round they answer, so each results entry is paired
 * with the closest earlier round still waiting, when it answers exactly that
 * round's calls; the service takes results only for the last round. A
 * message this page sent keeps the key it was shown under, through its
 * message ids.
 */
export function historyMessages(record: ConversationRecord, aliases: ReadonlyMap<string, string> = new Map()): Message[] {
  const messages: Message[] = [];
  const waiting: number[] = [];
  for (const entry of record.entries) {
    if (entry.kind === "toolResults") {
      const index = waiting.at(-1);
      const round = messages[index ?? -1];
      if (index !== undefined && round?.role === "tools" && answers(round, entry.results)) {
        messages[index] = withResults(round, entry.results);
        waiting.pop();
      }
      continue;
    }
    const message = messageOf(entry, aliases);
    if (message?.role === "tools") {
      waiting.push(messages.length);
    }
    if (message) {
      messages.push(message);
    }
  }
  return messages;
}

export function replaced(messages: readonly Message[], key: string, change: (message: Message) => Message): Message[] {
  return messages.map((message) => {
    if (message.key !== key) {
      return message;
    }
    return change(message);
  });
}

export function upserted(messages: readonly Message[], message: Message): Message[] {
  if (messages.some((existing) => existing.key === message.key)) {
    return replaced(messages, message.key, () => message);
  }
  return [...messages, message];
}

const terminalKinds: readonly string[] = ["assistantMessage", "turnFailed", "toolCalls"];

/*
 * What a sent chain shows that history does not hold yet, Turn by Turn: the
 * message while its first Turn is missing, a round's results while the
 * results Turn answering it is missing, and how the chain ended while its
 * last Turn is missing.
 */
function unconfirmedKeys(chain: SentChain, stored: ReadonlySet<string | undefined>, answered: ReadonlySet<string | undefined>): string[] {
  const keys = chain.deliveries.filter((delivery) => !stored.has(delivery.messageID)).flatMap((delivery) => delivery.round ?? []).map(callsKey);
  const messages = chain.deliveries.filter((delivery) => delivery.round === undefined);
  if (messages.length > 0 && !messages.some((delivery) => stored.has(delivery.messageID))) {
    keys.push(chain.key);
  }
  const last = chain.deliveries.at(-1);
  if (last && !answered.has(last.messageID)) {
    keys.push(answerKey(chain.key));
  }
  return keys;
}

/*
 * The stored history of a session, with what its sent chains show that
 * history does not hold yet in place of or after it, then the messages it
 * sent that have not gone out yet. A chain history fully holds is forgotten.
 */
export function shownWith(record: ConversationRecord, target: Session, host: { messages: () => readonly Message[] }): Message[] {
  const stored = new Set(record.entries.map((entry) => entry.messageID));
  const answered = new Set(record.entries.filter((entry) => terminalKinds.includes(entry.kind)).map((entry) => entry.messageID));
  const keys = new Set<string>();
  target.chains = target.chains.filter((chain) => {
    const missing = unconfirmedKeys(chain, stored, answered);
    for (const key of missing) {
      keys.add(key);
    }
    return missing.length > 0;
  });
  const kept = new Map(host.messages().filter((message) => keys.has(message.key)).map((message) => [message.key, message]));
  const history = historyMessages(record, target.aliases).map((message) => kept.get(message.key) ?? message);
  const shown = new Set(history.map((message) => message.key));
  const after = new Map<string | undefined, Message[]>();
  let anchor: string | undefined;
  for (const message of host.messages()) {
    if (shown.has(message.key)) {
      anchor = message.key;
    } else if (kept.has(message.key)) {
      after.set(anchor, [...(after.get(anchor) ?? []), message]);
    }
  }
  const waiting = host.messages().filter((message) => !shown.has(message.key) && target.pending.has(message.key));
  return [...(after.get(undefined) ?? []), ...history.flatMap((message) => [message, ...(after.get(message.key) ?? [])]), ...waiting];
}
