import type { EntryContent } from "./entryCodec.js";
import type { Outcome } from "./log.js";
import { streamModel } from "./modelStream.js";
import type { ModelRequest } from "./modelRequest.js";
import type { ModelCall } from "./modelStream.js";
import type { AssembledRequest } from "./requestAssembly.js";
import { TurnFailure } from "./turnFailure.js";
import type { Send, UnsequencedEvent } from "./turnEvents.js";
import type { Settlement } from "./turnStore.js";
import type { UsageRecord } from "./usageLedger.js";
import { createMeter, meteredUsage } from "./usageMeter.js";
import type { UsageMeter } from "./usageMeter.js";

export type ModelResult = { content: EntryContent; outcome: Outcome };

export type AssembleFrom = (historyStart: number) => AssembledRequest | undefined;

export type CallUsage = Omit<UsageRecord, "turnID" | "kind" | "modelID">;

export interface Answer {
  result: ModelResult;
  historyStart?: number;
  usage: CallUsage[];
}

const contextTooLong: ModelResult = { content: { kind: "turnFailed", reason: "contextTooLong" }, outcome: "contextTooLong" };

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
      return { content: { kind: "toolCalls", text, calls: next.value }, outcome: "toolResultsRequired" };
    }
    return { content: { kind: "assistantMessage", text }, outcome: "completed" };
  } catch (error) {
    if (error instanceof TurnFailure) {
      return { content: { kind: "turnFailed", reason: error.reason }, outcome: error.outcome };
    }
    return { content: { kind: "turnFailed", reason: "modelFailed" }, outcome: "internalError" };
  } finally {
    await stream.return([]);
  }
}

async function meteredRun(call: ModelCall, assembled: AssembledRequest, request: Omit<ModelRequest, "messages">, send: Send, signal: AbortSignal, attempt: number, usage: CallUsage[]): Promise<ModelResult> {
  const meter = createMeter();
  const result = await runModel(call, { ...request, messages: assembled.messages }, send, signal, meter);
  const metered = meteredUsage(meter, assembled.estimatedTokens);
  if (metered) {
    usage.push({ attempt, ...metered });
  }
  return result;
}

/*
 * Answers the Turn from the request prepared at admission. When the provider
 * refuses it as longer than its context, the history start moves one step
 * further and the model is called once more; a second refusal, or no step
 * left, fails the Turn as contextTooLong. Both calls share the Turn's
 * deadline, and each one that started streaming answers its usage. Answers
 * the history start the last request used.
 */
export async function answerWithinContext(call: ModelCall, first: AssembledRequest | undefined, assembleFrom: AssembleFrom, request: Omit<ModelRequest, "messages">, send: Send, signal: AbortSignal): Promise<Answer> {
  const usage: CallUsage[] = [];
  if (!first) {
    return { result: contextTooLong, usage };
  }
  const result = await meteredRun(call, first, request, send, signal, 0, usage);
  if (result.outcome !== "contextTooLong" || first.shorterStart === undefined) {
    return { result, historyStart: first.historyStart, usage };
  }
  const shorter = assembleFrom(first.shorterStart);
  if (!shorter) {
    return { result: contextTooLong, historyStart: first.historyStart, usage };
  }
  return { result: await meteredRun(call, shorter, request, send, signal, 1, usage), historyStart: shorter.historyStart, usage };
}

export function turnEnding(settlement: Settlement, result: ModelResult): { events: UnsequencedEvent[]; outcome: Outcome } {
  if (settlement === "deleted") {
    return { events: [{ kind: "turn.failed", failure: { reason: "conversationDeleted" } }], outcome: "conversationDeleted" };
  }
  if (settlement === "expired") {
    return { events: [{ kind: "turn.failed", failure: { reason: "turnExpired" } }], outcome: "turnExpired" };
  }
  if (result.content.kind === "turnFailed") {
    return { events: [{ kind: "turn.failed", failure: { reason: result.content.reason } }], outcome: result.outcome };
  }
  if (result.content.kind === "toolCalls") {
    const calls: UnsequencedEvent[] = result.content.calls.map((call) => ({ kind: "tool.call", ...call }));
    return { events: [...calls, { kind: "turn.toolResultsRequired" }], outcome: result.outcome };
  }
  return { events: [{ kind: "turn.completed" }], outcome: result.outcome };
}
