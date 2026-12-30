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
  unreported?: CallUsage;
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

function estimatedInput(attempt: number, inputTokens: number): CallUsage {
  return { attempt, inputTokens, cachedInputTokens: 0, outputTokens: 0, estimated: true };
}

async function meteredRun(call: ModelCall, assembled: AssembledRequest, request: Omit<ModelRequest, "messages">, send: Send, signal: AbortSignal, attempt: number, usage: CallUsage[]): Promise<{ result: ModelResult; meter: UsageMeter; unreported?: CallUsage }> {
  const meter = createMeter();
  const result = await runModel(call, { ...request, messages: assembled.messages }, send, signal, meter);
  const metered = meteredUsage(meter, assembled.estimatedTokens);
  if (metered) {
    usage.push({ attempt, ...metered });
    return { result, meter };
  }
  if (meter.requestedAt !== undefined) {
    return { result, meter, unreported: estimatedInput(attempt, assembled.estimatedTokens) };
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
  const { result, meter, unreported } = await meteredRun(call, first, request, send, signal, 0, usage);
  const retry = overflowRetry(first);
  if (result.content.kind !== "turnFailed" || result.content.reason !== "contextTooLong" || !retry) {
    return { result, historyStart: first.historyStart, usage, answered: meter, unreported };
  }
  const shorter = assembleFrom(retry.historyStart, retry.passageCount, retry.documentScale);
  if (!shorter) {
    return { result: contextTooLong, historyStart: first.historyStart, usage, unreported };
  }
  const second = await meteredRun(call, shorter, request, send, signal, 1, usage);
  return { result: second.result, historyStart: shorter.historyStart, usage, answered: second.meter, unreported: second.unreported };
}

/*
 * The usage of a Turn. When the cancellation ended it, its last call, if it
 * left without reporting usage, is also charged its estimated input,
 * whatever its Assistant; when no call left at all, an Assistant without a
 * backend is still charged the estimated input of the prepared request,
 * since its budgets are the only bound on a caller no backend vouches for.
 */
export function turnUsage(answer: Answer, cancelled: boolean, prepared: AssembledRequest | undefined, noBackend: boolean): CallUsage[] {
  if (!cancelled) {
    return answer.usage;
  }
  if (answer.unreported) {
    return [...answer.usage, answer.unreported];
  }
  if (answer.usage.length > 0) {
    return answer.usage;
  }
  if (noBackend && prepared) {
    return [estimatedInput(0, prepared.estimatedTokens)];
  }
  return [];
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
