import type { ToolCall } from "@usewisp/embed-protocol/turn";
import type { ConversationEvent, TurnOutcome } from "@usewisp/embed-sdk/turnStream";
import { answerKey, callsKey, cardsOf, failedAnswer, replaced, upserted, withResults } from "./conversationStore.js";
import type { Message, MessageSource } from "./conversationStore.js";

export interface Delivery {
  messageID: string;
  round?: string;
}

export interface LiveSend {
  key: string;
  turnID?: string;
  calls: ToolCall[];
  reply: string;
  deliveries: Delivery[];
  turns: string[];
  owning: boolean;
  streaming?: string;
  answering?: string;
}

export interface LiveView {
  messages: readonly Message[];
  reply: string;
}

function withTurnID(messages: readonly Message[], key: string, turnID: string): Message[] {
  return replaced(messages, key, (message) => ({ ...message, turnID: message.turnID ?? turnID }));
}

function resultsApplied(messages: readonly Message[], turnID: string, results: Parameters<typeof withResults>[1]): Message[] {
  return replaced(messages, callsKey(turnID), (message) => {
    if (message.role !== "tools") {
      return message;
    }
    return withResults(message, results);
  });
}

/*
 * Applies one event of a send to what is shown. Every send keeps its own
 * rounds and their results up to date; only the newest send shows its
 * streamed reply. The message ids a send's Turns go out under all name the
 * message the End User typed, so that history shows it under the same key.
 */
export function applyEvent(view: LiveView, live: LiveSend, event: ConversationEvent, aliases: Map<string, string>, newest: boolean): LiveView {
  if (event.kind === "turn.sending") {
    live.owning = live.answering === undefined || live.turns.includes(live.answering);
    if (live.owning) {
      live.deliveries.push({ messageID: event.messageID, round: live.answering });
      aliases.set(event.messageID, live.key);
    }
    live.answering = undefined;
    return view;
  }
  if (event.kind === "turn.started") {
    live.streaming = event.turnID;
    live.calls = [];
    live.reply = "";
    if (!live.owning) {
      return view;
    }
    live.turnID = event.turnID;
    live.turns.push(event.turnID);
    return { messages: withTurnID(view.messages, live.key, event.turnID), reply: view.reply };
  }
  if (event.kind === "text.delta") {
    live.reply += event.text;
    if (newest && live.owning) {
      return { messages: view.messages, reply: live.reply };
    }
    return view;
  }
  if (event.kind === "tool.call") {
    const { seq: _seq, kind: _kind, ...call } = event;
    live.calls.push(call);
    return view;
  }
  if (event.kind === "turn.toolResultsRequired" && live.streaming) {
    let source: MessageSource = "history";
    if (live.owning) {
      source = "currentClient";
    }
    const round: Message = { key: callsKey(live.streaming), source, role: "tools", turnID: live.streaming, text: live.reply, calls: cardsOf(live.calls), outstanding: true };
    live.reply = "";
    let reply = view.reply;
    if (newest) {
      reply = "";
    }
    return { messages: upserted(view.messages, round), reply };
  }
  if (event.kind === "tool.results") {
    if (event.recovered && live.owning) {
      live.turns.push(event.turnID);
    }
    live.answering = event.turnID;
    return { messages: resultsApplied(view.messages, event.turnID, event.results), reply: view.reply };
  }
  return view;
}

export function withOutcome(messages: readonly Message[], live: LiveSend, outcome: TurnOutcome): readonly Message[] {
  const key = answerKey(live.key);
  if (outcome.status === "completed") {
    return upserted(messages, { key, source: "currentClient", role: "assistant", turnID: live.turnID, text: outcome.text });
  }
  if (outcome.status === "failed" && outcome.reason !== "aborted") {
    return upserted(messages, failedAnswer({ key, source: "currentClient", turnID: live.turnID }, outcome.partialText ?? "", outcome.reason, outcome.detail));
  }
  return messages;
}
