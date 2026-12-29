import type { ModelFailureDetail, TurnFailureReason, TurnTimings } from "@usewisp/embed-protocol/turn";
import type { EntryContent } from "./entryCodec.js";
import { streamModel } from "./modelStream.js";
import type { ModelRequest } from "./modelRequest.js";
import type { ModelCall } from "./modelStream.js";
import type { AssembledRequest } from "./requestAssembly.js";
import { failureDetail, TurnFailure } from "./turnFailure.js";
import type { BillingRefusal } from "./billingRefusal.js";
import type { Send, UnsequencedEvent } from "./turnEvents.js";
import type { Settlement } from "./turnStore.js";
import type { UsageRecord } from "./usageLedger.js";
import { createMeter, meteredUsage } from "./usageMeter.js";
import type { UsageMeter } from "./usageMeter.js";

export type ModelResult = { content: EntryContent; billingRefusal?: BillingRefusal };

type FailedContent = Extract<EntryContent, { kind: "turnFailed" }>;

export type AssembleFrom = (historyStart: number, passageCount: number, documentScale: number) => AssembledRequest | undefined;

export type CallUsage = Omit<UsageRecord, "turnID" | "kind" | "modelID">;

export interface Answer {
  result: ModelResult;
  historyStart?: number;
  usage: CallUsage[];
  answered?: UsageMeter;
}

const contextTooLong: ModelResult = { content: { kind: "turnFailed", reason: "contextTooLong" } };

function overflowRetry(first: AssembledRequest): { historyStart: number; passageCount: number; documentScale: number } | undefined {
  let documentScale = first.documentScale;
  if (first.carriesDocuments) {
    documentScale /= 3;
  }
  if (first.shorterStart !== undefined) {
    return { historyStart: first.shorterStart, passageCount: first.passageCount, documentScale };
  }
  if (first.passageCount > 0) {
    return { historyStart: first.historyStart, passageCount: Math.floor(first.passageCount / 2), documentScale };
  }
  if (first.carriesDocuments) {
    return { historyStart: first.historyStart, passageCount: first.passageCount, documentScale };
  }
  return undefined;
}

async function runModel(call: ModelCall, request: ModelRequest, send: Send, signal: AbortSignal, meter: UsageMeter): Promise<ModelResult> {
  let text = "";
  const stream = streamModel(call, request, signal, meter);
  try {
    let next = await stream.next();
    while (!next.done) {
      text += next.value;
      send({ kind: "text.delta", text: next.value });
      next = await stream.next();
    }
    if (next.value.length > 0) {
      return { content: { kind: "toolCalls", text, calls: next.value } };
    }
    return { content: { kind: "assistantMessage", text } };
  } catch (error) {
    const failed: FailedContent = { kind: "turnFailed", reason: "modelFailed" };
    let billingRefusal: BillingRefusal | undefined;
    if (error instanceof TurnFailure) {
      failed.reason = error.reason;
      billingRefusal = error.billingRefusal;
      const detail = failureDetail(error);
      if (detail) {
        failed.detail = detail;
      }
    }
    if (text !== "") {
      failed.partialText = text;
      return { content: failed };
    }
    return { content: failed, billingRefusal };
  } finally {
    await stream.return([]);
  }
}

async function meteredRun(call: ModelCall, assembled: AssembledRequest, request: Omit<ModelRequest, "messages">, send: Send, signal: AbortSignal, attempt: number, usage: CallUsage[]): Promise<{ result: ModelResult; meter: UsageMeter }> {
  const meter = createMeter();
  const result = await runModel(call, { ...request, messages: assembled.messages }, send, signal, meter);
  const metered = meteredUsage(meter, assembled.estimatedTokens);
  if (metered) {
    usage.push({ attempt, ...metered });
  }
  return { result, meter };
}

/*
 * Answers the Turn from its first request. When the provider refuses it as
 * longer than its context, the history start moves one step further, or,
 * with no step left, half of the retrieved passages are dropped; when the
 * current message carries documents, the documents of every replayed
 * message get a third as much in either case. The model is then called once
 * more; a second refusal, or nothing left to drop, fails the Turn as
 * contextTooLong. Both calls share the Turn's deadline,
 * and each one that started streaming answers its usage. Answers the history
 * start the last request used.
 */
export async function answerWithinContext(call: ModelCall, first: AssembledRequest | undefined, assembleFrom: AssembleFrom, request: Omit<ModelRequest, "messages">, send: Send, signal: AbortSignal): Promise<Answer> {
  const usage: CallUsage[] = [];
  if (!first) {
    return { result: contextTooLong, usage };
  }
  const { result, meter } = await meteredRun(call, first, request, send, signal, 0, usage);
  const retry = overflowRetry(first);
  if (result.content.kind !== "turnFailed" || result.content.reason !== "contextTooLong" || !retry) {
    return { result, historyStart: first.historyStart, usage, answered: meter };
  }
  const shorter = assembleFrom(retry.historyStart, retry.passageCount, retry.documentScale);
  if (!shorter) {
    return { result: contextTooLong, historyStart: first.historyStart, usage };
  }
  const second = await meteredRun(call, shorter, request, send, signal, 1, usage);
  return { result: second.result, historyStart: shorter.historyStart, usage, answered: second.meter };
}

export function turnEnding(settlement: Settlement, result: ModelResult, timings: TurnTimings | undefined): UnsequencedEvent[] {
  if (settlement === "deleted") {
    return [{ kind: "turn.failed", failure: { reason: "conversationDeleted" } }];
  }
  if (result.content.kind === "turnFailed") {
    const failure: { reason: TurnFailureReason; detail?: ModelFailureDetail } = { reason: result.content.reason };
    if (result.content.detail) {
      failure.detail = result.content.detail;
    }
    return [{ kind: "turn.failed", failure }];
  }
  if (result.content.kind === "toolCalls") {
    const calls: UnsequencedEvent[] = result.content.calls.map((call) => ({ kind: "tool.call", ...call }));
    return [...calls, { kind: "turn.toolResultsRequired", timings }];
  }
  return [{ kind: "turn.completed", timings }];
}
