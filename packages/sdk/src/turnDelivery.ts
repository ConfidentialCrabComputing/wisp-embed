import { maxCallsPerRound, maxCallsPerRoundHeader } from "@usewisp/embed-protocol/turn";
import type { ConversationRecord } from "@usewisp/embed-protocol/conversation";
import { claimCreation, deliver } from "./conversationState.js";
import type { ConversationState, Delivery, TurnDraft } from "./conversationState.js";
import { anySignal, failureOf, isResponse, RequestFailed } from "./transport.js";
import type { Transport } from "./transport.js";
import { aborted, failedOutcome, readTurn, withPartialText } from "./turnStream.js";
import type { ConversationEvent, TurnEnd } from "./turnStream.js";
import { storedOutcome } from "./turnOutcomes.js";
import { turnStatus } from "./clientStatus.js";

const callsPerRoundHeaders = { [maxCallsPerRoundHeader]: String(maxCallsPerRound) };

export type Read = (signal?: AbortSignal, observeStatus?: false) => Promise<ConversationRecord>;

export interface DeliveryTarget {
  transport: Transport;
  state: ConversationState;
  path: string;
  fetchRecord: Read;
}

export interface DeliveryOptions {
  onEvent?: (event: ConversationEvent) => void;
  signal?: AbortSignal;
}

type Sent = { kind: "answered"; end: TurnEnd } | { kind: "rejected" | "lost"; failure: RequestFailed; partialText?: string };

type Recovery = { kind: "read"; record: ConversationRecord } | { kind: "absent" } | { kind: "incomplete"; failure: RequestFailed };

const waitMs = 2_000;
const recoveryReadTimeoutMs = 10_000;

const lostReasons: readonly string[] = ["responseLost", "streamBroken"];

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

async function transmit(target: DeliveryTarget, delivery: Delivery, options: DeliveryOptions, own: (turnID: string) => void): Promise<Sent> {
  const answer = await target.transport.send(target.path, { method: "POST", body: delivery.body, accept: "text/event-stream", headers: callsPerRoundHeaders, signal: options.signal, resendAfterRenewal: false, observeStatus: false });
  if (!isResponse(answer) && answer.failure === "requestRejected") {
    return { kind: "rejected", failure: await failureOf(answer) };
  }
  if (!isResponse(answer) || !answer.ok || !answer.body) {
    const failure = await failureOf(answer);
    if (lostReasons.includes(failure.reason)) {
      return { kind: "lost", failure };
    }
    if (failure.code === "turnCancelled") {
      return { kind: "answered", end: { status: "failed", reason: "cancelled", endedBy: "service" } };
    }
    return { kind: "answered", end: failedOutcome(failure) };
  }
  const streamed = await readTurn(answer.body, (event) => {
    if (event.kind === "turn.started") {
      delivery.stored();
      own(event.turnID);
    }
    options.onEvent?.(event);
  });
  const { outcome } = streamed;
  if (outcome.status === "failed" && (outcome.reason === "responseLost" || outcome.reason === "streamBroken")) {
    return { kind: "lost", failure: new RequestFailed(outcome.reason), partialText: outcome.partialText };
  }
  return { kind: "answered", end: outcome };
}

async function recoveryRead(target: DeliveryTarget, delivery: Delivery, signal: AbortSignal | undefined): Promise<Recovery> {
  const timeout = AbortSignal.timeout(recoveryReadTimeoutMs);
  const stopped = anySignal(target.transport.closing, signal);
  try {
    return { kind: "read", record: await target.fetchRecord(anySignal(timeout, stopped), false) };
  } catch (error) {
    if (!(error instanceof RequestFailed)) {
      throw error;
    }
    if (delivery.creates && error.reason === "refused" && error.httpStatus === 404) {
      return { kind: "absent" };
    }
    if (error.reason === "aborted" && timeout.aborted && !stopped.aborted) {
      return { kind: "incomplete", failure: new RequestFailed("responseLost") };
    }
    return { kind: "incomplete", failure: error };
  }
}

function shows(record: ConversationRecord, messageID: string): boolean {
  return record.runningMessageID === messageID || record.entries.some((entry) => entry.messageID === messageID);
}

/*
 * Carries on from a Turn a read shows: while the service names it running,
 * reports it unfinished once and reads again every two seconds, with no
 * deadline of its own (the service ends every Turn); then answers what that
 * Turn stored. A wait read that does not complete ends the wait with its
 * failure, except the absent Conversation of a creating Turn, which shows
 * nothing.
 */
async function follow(target: DeliveryTarget, delivery: Delivery, record: ConversationRecord, options: DeliveryOptions): Promise<TurnEnd> {
  const stopped = anySignal(target.transport.closing, options.signal);
  let current = record;
  let announced = false;
  if (current.entries.some((entry) => entry.messageID === delivery.messageID)) {
    delivery.stored();
  }
  while (current.runningMessageID === delivery.messageID) {
    if (!announced) {
      announced = true;
      options.onEvent?.({ kind: "turn.unfinished" });
    }
    await pause(waitMs, stopped);
    if (stopped.aborted) {
      return aborted;
    }
    const read = await recoveryRead(target, delivery, options.signal);
    if (read.kind === "incomplete") {
      if (stopped.aborted) {
        return aborted;
      }
      return failedOutcome(read.failure);
    }
    if (read.kind === "absent") {
      return storedOutcome(undefined, delivery.messageID);
    }
    current = read.record;
    if (current.entries.some((entry) => entry.messageID === delivery.messageID)) {
      delivery.stored();
    }
  }
  if (current.entries.some((entry) => entry.messageID === delivery.messageID)) {
    delivery.stored();
  }
  return storedOutcome(current, delivery.messageID);
}

async function afterLoss(target: DeliveryTarget, delivery: Delivery, failure: RequestFailed, options: DeliveryOptions): Promise<TurnEnd> {
  const read = await recoveryRead(target, delivery, options.signal);
  if (anySignal(target.transport.closing, options.signal).aborted) {
    return aborted;
  }
  if (read.kind !== "read" || !shows(read.record, delivery.messageID)) {
    return failedOutcome(failure);
  }
  return follow(target, delivery, read.record, options);
}

/*
 * Sends one Turn under its message id, at most twice. A rejected request is
 * sent again only when a completed read of the Conversation does not show
 * it; a lost response or broken stream is never sent again: one read shows
 * the Turn or the original failure stands. A Turn a read shows is followed
 * to what it stored.
 */
interface Delivered {
  end: TurnEnd;
  tokenExpired: boolean;
}

async function sendOnce(target: DeliveryTarget, draft: TurnDraft, options: DeliveryOptions, own: (turnID: string) => void, onStored?: () => void): Promise<Delivered> {
  const initialDelivery = deliver(target.state, draft);
  let stored = false;
  const delivery: Delivery = {
    ...initialDelivery,
    stored: () => {
      if (stored) {
        return;
      }
      stored = true;
      initialDelivery.stored();
      onStored?.();
    },
  };
  try {
    options.onEvent?.({ kind: "turn.sending", messageID: delivery.messageID });
    const first = await transmit(target, delivery, options, own);
    if (first.kind === "answered") {
      return { end: first.end, tokenExpired: tokenExpiredEnd(first.end) };
    }
    if (first.kind === "lost") {
      return { end: withPartialText(await afterLoss(target, delivery, first.failure, options), first.partialText), tokenExpired: false };
    }
    const read = await recoveryRead(target, delivery, options.signal);
    if (anySignal(target.transport.closing, options.signal).aborted) {
      return { end: aborted, tokenExpired: false };
    }
    if (read.kind === "incomplete") {
      return { end: failedOutcome(first.failure), tokenExpired: false };
    }
    if (read.kind === "read" && shows(read.record, delivery.messageID)) {
      return { end: await follow(target, delivery, read.record, options), tokenExpired: false };
    }
    const second = await transmit(target, delivery, options, own);
    if (second.kind === "answered") {
      return { end: second.end, tokenExpired: tokenExpiredEnd(second.end) };
    }
    if (second.kind === "rejected") {
      return { end: failedOutcome(second.failure), tokenExpired: false };
    }
    return { end: withPartialText(await afterLoss(target, delivery, second.failure, options), second.partialText), tokenExpired: false };
  } finally {
    delivery.ended();
  }
}

function tokenExpiredEnd(end: TurnEnd): boolean {
  return end.status === "failed" && end.httpStatus === 401 && end.code === "tokenExpired";
}

/*
 * Delivers a Turn of any kind. A Turn refused because its Session Token
 * expired is sent once more, with the fresh token, as a new Turn with its own
 * message id and sends.
 */
export async function deliverTurn(target: DeliveryTarget, draft: TurnDraft, options: DeliveryOptions, own: (turnID: string) => void, onStored?: () => void): Promise<TurnEnd> {
  const { statusFeed } = target.transport;
  const token = statusFeed.begin();
  const settle = claimCreation(target.state);
  try {
    let sent = await sendOnce(target, draft, options, own, onStored);
    if (sent.tokenExpired) {
      sent = await sendOnce(target, draft, options, own, onStored);
    }
    statusFeed.observe(token, turnStatus(sent.end), "turn");
    return sent.end;
  } finally {
    settle();
  }
}
