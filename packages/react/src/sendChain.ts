import type { PreparedDocument } from "@usewisp/embed-sdk/messageDocuments";
import type { ConversationRecord } from "@usewisp/embed-protocol/conversation";
import { isSessionTokenSourceError } from "@usewisp/embed-sdk/client";
import type { SessionTokenSourceError } from "@usewisp/embed-sdk/client";
import type { Conversation } from "@usewisp/embed-sdk/conversation";
import { isMissing, isRetryable, maxBackoffMs, pause, pollMs } from "./retries.js";
import { RequestFailed } from "@usewisp/embed-sdk/transport";
import type { ConversationEvent, TurnOutcome } from "@usewisp/embed-sdk/turnStream";
import { shownWith } from "./conversationStore.js";
import type { Message } from "./conversationStore.js";
import type { ConversationSnapshot, MessagePayload, Session } from "./conversationTypes.js";
import { applyEvent, withOutcome } from "./liveTurn.js";
import type { LiveSend } from "./liveTurn.js";

export interface SendHost {
  snapshot: () => ConversationSnapshot;
  attachment: () => number;
  current: (session: Session, attachment: number) => boolean;
  localKey: () => string;
  beginSend: () => number;
  newest: (send: number) => boolean;
  running: (change: number) => void;
  beginOperation: () => number;
  show: (change: Partial<ConversationSnapshot>) => void;
  sessionSucceeded: (mark: number) => void;
  setSessionError: (message: string, context?: unknown) => void;
  notifyError: (message: string, context?: unknown) => void;
  message: (payload: MessagePayload) => void;
}

const shownByClientStatus: readonly string[] = ["attestationFailed", "busy", "channelFailed", "requestRejected", "responseLost", "streamBroken"];

export function safely(call: () => void): void {
  try {
    call();
  } catch (error) {
    globalThis.reportError?.(error);
  }
}

export function isAborted(error: unknown): boolean {
  return error instanceof RequestFailed && error.reason === "aborted";
}

export function tokenSourceErrorOf(value: unknown): SessionTokenSourceError | undefined {
  if (typeof value === "object" && value !== null && "cause" in value && isSessionTokenSourceError(value.cause)) {
    return value.cause;
  }
  return undefined;
}

export function describeFailure(error: unknown): string {
  const source = tokenSourceErrorOf(error);
  if (source) {
    return source.kind;
  }
  if (error instanceof RequestFailed) {
    return error.code ?? error.reason;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function report(host: SendHost, current: () => boolean, outcome: TurnOutcome, live: LiveSend, mark: number): void {
  if (outcome.status === "completed") {
    host.sessionSucceeded(mark);
    if (!current()) {
      return;
    }
    host.message({ message: outcome.text, role: "agent", turnID: live.turnID });
    return;
  }
  if (outcome.status === "limit") {
    host.notifyError("limit", outcome);
    return;
  }
  if (outcome.reason === "aborted" || outcome.reason === "cancelled") {
    return;
  }
  if (shownByClientStatus.includes(outcome.reason) || (outcome.httpStatus ?? 0) >= 500) {
    host.notifyError(outcome.code ?? outcome.reason, outcome);
    return;
  }
  host.setSessionError(outcome.code ?? outcome.reason, outcome);
}

async function storedHistory(host: SendHost, current: () => boolean, target: Session, conversation: Conversation, send: number, live: LiveSend): Promise<ConversationRecord | undefined> {
  let waitMs = pollMs;
  while (current() && host.newest(send)) {
    try {
      const record = await conversation.readHistory(target.abort.signal, { observeStatus: false });
      if (!live.deliveries.some((delivery) => delivery.messageID === record.runningMessageID)) {
        return record;
      }
      waitMs = pollMs;
    } catch (error) {
      if (isAborted(error) || !current() || !host.newest(send) || (isMissing(error) && target.kind !== "stored")) {
        return undefined;
      }
      if (!isRetryable(error)) {
        host.setSessionError(describeFailure(error), error);
        return undefined;
      }
    }
    await pause(waitMs, target.abort.signal);
    waitMs = Math.min(waitMs * 2, maxBackoffMs);
  }
  return undefined;
}

/*
 * Replaces the messages with stored history once a send's chain ends and
 * history no longer runs it, keeping what the session's sent chains show
 * that history does not hold yet.
 */
async function reconcile(host: SendHost, current: () => boolean, target: Session, conversation: Conversation, send: number, live: LiveSend): Promise<void> {
  let record: ConversationRecord | undefined;
  try {
    record = await storedHistory(host, current, target, conversation, send, live);
  } finally {
    if (target.unsettledSend === send) {
      target.unsettledSend = undefined;
    }
  }
  if (!record || !current() || !host.newest(send)) {
    return;
  }
  target.kind = "stored";
  target.revision += 1;
  host.show({ messages: shownWith(record, target, { messages: () => host.snapshot().messages }) });
}

/*
 * Sends one End User message and follows its chain to the end. The message
 * shows at once under a key of its own, which its stored entries keep, and
 * counts as replying until its chain ends. Once its first Turn goes out it
 * is reported to onMessage and becomes the newest send: only the newest send
 * shows a streamed reply and replaces the messages with stored history once
 * its chain ends, while every send updates its own rounds. A send refused
 * before it goes out leaves the others as they were. Nothing of a send
 * changes what is shown once its session ended or its client was replaced.
 */
export async function sendMessage(host: SendHost, target: Session, conversation: Conversation, text: string, images: Blob[], documents: PreparedDocument[], settled: () => void): Promise<TurnOutcome> {
  const attachment = host.attachment();
  const current = () => host.current(target, attachment);
  const sameSession = () => host.current(target, host.attachment());
  let mark = 0;
  let send = 0;
  const live: LiveSend = { key: host.localKey(), calls: [], reply: "", deliveries: [], turns: [], owning: true };
  const user: Message = {
    key: live.key,
    source: "currentClient",
    role: "user",
    text,
    images: images.map((image, position) => ({ mediaType: image.type, byteLength: image.size, position })),
    documents: documents.map((document) => document.description),
  };
  host.show({ messages: [...host.snapshot().messages, user] });
  target.pending.add(user.key);
  target.revision += 1;
  host.running(1);
  const onEvent = (event: ConversationEvent) => {
    if (!current()) {
      return;
    }
    if (event.kind === "turn.sending" && target.kind === "started") {
      target.kind = "creating";
    }
    if (event.kind === "turn.sending" && send === 0) {
      mark = host.beginOperation();
      target.pending.delete(user.key);
      send = host.beginSend();
      host.show({ reply: "" });
      host.message({ message: text, role: "user" });
    }
    if (event.kind === "turn.started") {
      target.kind = "stored";
      target.updates = [];
    }
    const before = host.snapshot();
    const view = applyEvent({ messages: before.messages, reply: before.reply }, live, event, target.aliases, host.newest(send));
    if (view.messages !== before.messages || view.reply !== before.reply) {
      host.show({ messages: view.messages, reply: view.reply });
    }
  };
  try {
    let outcome: TurnOutcome;
    try {
      outcome = await conversation.sendMessage(text, { images, documents, onEvent, signal: target.abort.signal });
    } catch (error) {
      settled();
      if (sameSession()) {
        host.show({ messages: host.snapshot().messages.filter((message) => message.key !== user.key) });
      }
      throw error;
    }
    if (outcome.status === "failed" && current() && host.newest(send)) {
      target.unsettledSend = send;
    }
    settled();
    if (send === 0 && sameSession()) {
      host.show({ messages: host.snapshot().messages.filter((message) => message.key !== user.key) });
    }
    if (!current()) {
      return outcome;
    }
    if (live.deliveries.length > 0) {
      target.chains.push({ key: live.key, deliveries: live.deliveries });
    }
    report(host, current, outcome, live, mark);
    if (current() && host.newest(send)) {
      host.show({ messages: withOutcome(host.snapshot().messages, live, outcome), reply: "" });
      void reconcile(host, current, target, conversation, send, live);
    }
    return outcome;
  } finally {
    settled();
    target.pending.delete(user.key);
    if (current()) {
      host.running(-1);
    }
  }
}
