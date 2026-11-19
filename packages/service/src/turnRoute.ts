import { maxContextualUpdatesJSONBytes } from "@wisp-embed/protocol/contextualUpdate";
import { sseFrame } from "@wisp-embed/protocol/sse";
import { boundedToolOutcome, maxToolResultBytes } from "@wisp-embed/protocol/toolResult";
import { maxCallsPerRound, turnRequestSchema } from "@wisp-embed/protocol/turn";
import type { ToolCall, TurnFailureReason, TurnRequest } from "@wisp-embed/protocol/turn";
import type { Hono, MiddlewareHandler } from "hono";
import type pg from "pg";
import type { AssistantLimits } from "./assistantDocument.js";
import { reconcileWithdrawnModel } from "./assistants.js";
import { preflight, requireSessionToken, varyOnOrigin } from "./browserAccess.js";
import type { Catalogue } from "./catalogue.js";
import type { StoredEntry } from "./conversations.js";
import type { EntryContent } from "./entryCodec.js";
import { parseUUID } from "./fieldSchemas.js";
import type { Environment, Http } from "./http.js";
import { base64Length, checkedImages } from "./imageCheck.js";
import type { CheckedImage } from "./imageCheck.js";
import type { Outcome } from "./log.js";
import { streamModel } from "./modelStream.js";
import type { ModelCall, ModelRequest, ProxySettings } from "./modelStream.js";
import { assembleRequest } from "./requestAssembly.js";
import type { AssembledRequest } from "./requestAssembly.js";
import type { Keyring } from "./rootKey.js";
import { provisionalTitle, titleConversation } from "./titles.js";
import { TurnFailure } from "./turnFailure.js";
import { acceptTurn, settleTurn } from "./turnStore.js";
import type { ConversationSnapshot, Settlement, TurnInput } from "./turnStore.js";

const turnRoute = "/v1/assistants/:assistantID/conversations/:conversationID/turns";
const maxQueuedBytes = 1024 * 1024;
const leaseMarginSeconds = 30;
const resultFramingBytes = 1024;
const maxTurnBodyBytes = maxCallsPerRound * (maxToolResultBytes + resultFramingBytes) + maxContextualUpdatesJSONBytes;
const imageFramingBytes = 64;
const maxToolRounds = 8;

type UnsequencedEvent =
  | { kind: "turn.started"; turnID: string; expiresAt: string }
  | { kind: "text.delta"; text: string }
  | ({ kind: "tool.call" } & ToolCall)
  | { kind: "turn.completed" }
  | { kind: "turn.toolResultsRequired" }
  | { kind: "turn.failed"; failure: { reason: TurnFailureReason } };

type Send = (event: UnsequencedEvent) => void;

const encoder = new TextEncoder();

/*
 * Answers with a server-sent event stream fed by produce, without ever making
 * produce wait for the browser: frames are queued in order, and a browser that
 * leaves or lets more than 1 MB pile up is detached. The Turn itself carries
 * on, so its outcome is stored whatever happens to the connection.
 */
function sseResponse(produce: (send: Send) => Promise<void>): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({}, new ByteLengthQueuingStrategy({ highWaterMark: maxQueuedBytes }));
  const writer = writable.getWriter();
  let detached = false;
  const detach = () => {
    if (!detached) {
      detached = true;
      void writer.abort().catch(() => undefined);
    }
  };
  writer.closed.catch(detach);
  let seq = 0;
  const send: Send = (event) => {
    seq += 1;
    if (detached) {
      return;
    }
    void writer.write(encoder.encode(sseFrame(String(seq), JSON.stringify({ seq, ...event })))).catch(detach);
    if ((writer.desiredSize ?? 0) < 0) {
      detach();
    }
  };
  void produce(send)
    .catch(() => undefined)
    .finally(() => {
      if (!detached) {
        void writer.close().catch(() => undefined);
      }
    });
  return new Response(readable, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
  });
}

type ModelResult = { content: EntryContent; outcome: Outcome };

type AssembleFrom = (historyStart: number) => AssembledRequest | undefined;

const contextTooLong: ModelResult = { content: { kind: "turnFailed", reason: "contextTooLong" }, outcome: "contextTooLong" };

async function runModel(call: ModelCall, request: ModelRequest, send: Send, signal: AbortSignal): Promise<ModelResult> {
  let text = "";
  const stream = streamModel(call, request, signal);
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

/*
 * Answers the Turn from the history kept from the stored start. When the
 * provider refuses the request as longer than its context, the start moves
 * one step further and the model is called once more; a second refusal, or
 * no step left, fails the Turn as contextTooLong. Both calls share the
 * Turn's deadline. Answers the history start the last request used.
 */
async function answerWithinContext(call: ModelCall, assembleFrom: AssembleFrom, storedStart: number, request: Omit<ModelRequest, "messages">, send: Send, signal: AbortSignal): Promise<{ result: ModelResult; historyStart?: number }> {
  const assembled = assembleFrom(storedStart);
  if (!assembled) {
    return { result: contextTooLong };
  }
  const result = await runModel(call, { ...request, messages: assembled.messages }, send, signal);
  if (result.outcome !== "contextTooLong" || assembled.shorterStart === undefined) {
    return { result, historyStart: assembled.historyStart };
  }
  const shorter = assembleFrom(assembled.shorterStart);
  if (!shorter) {
    return { result: contextTooLong, historyStart: assembled.historyStart };
  }
  return { result: await runModel(call, { ...request, messages: shorter.messages }, send, signal), historyStart: shorter.historyStart };
}

function turnEnding(settlement: Settlement, result: ModelResult): { events: UnsequencedEvent[]; outcome: Outcome } {
  if (settlement === "deleted") {
    return { events: [], outcome: "conversationDeleted" };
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

function turnBodyBytes(limits: AssistantLimits): number {
  return maxTurnBodyBytes + limits.imagesPerMessage * (base64Length(limits.imageBytes) + imageFramingBytes);
}

function turnInput(request: TurnRequest, images: CheckedImage[]): TurnInput {
  const contextualUpdates = request.contextualUpdates ?? [];
  if (request.toolResults) {
    const results = request.toolResults.results.map((result) => ({ callID: result.callID, outcome: boundedToolOutcome(result.outcome) }));
    return { kind: "results", roundTurnID: request.toolResults.turnID, results, contextualUpdates };
  }
  const text = request.message?.text ?? "";
  return { kind: "message", text, images, provisionalTitle: provisionalTitle(text), contextualUpdates };
}

function movedStart(snapshot: ConversationSnapshot, used: number | undefined): number | undefined {
  if (used === undefined || used === snapshot.historyStart) {
    return undefined;
  }
  return used;
}

function sinceLastMessage(entries: StoredEntry[]): { question: string; toolRounds: number } {
  const since = { question: "", toolRounds: 0 };
  for (const entry of entries) {
    if (entry.content.kind === "endUserMessage") {
      since.question = entry.content.text;
      since.toolRounds = 0;
    }
    if (entry.content.kind === "toolCalls") {
      since.toolRounds += 1;
    }
  }
  return since;
}

const refusals = { notFound: [404, "conversationNotFound"], busy: [409, "turnInProgress"], toolResultsRequired: [409, "toolResultsRequired"], toolResultsMismatch: [409, "toolResultsMismatch"] } as const;

export function registerTurnRoute(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring; catalogue: Catalogue; proxy: ProxySettings; turnTimeoutMs: number },
): void {
  const { pool, catalogue } = dependencies;
  const leaseSeconds = Math.ceil(dependencies.turnTimeoutMs / 1000) + leaseMarginSeconds;
  const limitBody: MiddlewareHandler<Environment> = (context, next) => http.limitBody(turnRoute, turnBodyBytes(context.get("admission").assistant.document.limits))(context, next);
  app.options(turnRoute, preflight(http, dependencies, turnRoute, ["POST"]));
  app.post(turnRoute, varyOnOrigin, requireSessionToken(http, dependencies, turnRoute), limitBody, async (context) => {
    const admission = context.get("admission");
    const { scope } = admission;
    if ((context.req.header("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      return http.fail(context, turnRoute, 415, "unsupportedMediaType");
    }
    const request = await http.readBody(context, turnRoute, turnRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const conversationID = parseUUID(context.req.param("conversationID"));
    if (!conversationID) {
      return http.fail(context, turnRoute, 404, "conversationNotFound");
    }
    const document = admission.assistant.document;
    let model = catalogue.find(document.model);
    if (!model) {
      await reconcileWithdrawnModel(pool, dependencies.keyring, catalogue, admission.assistant.assistantID);
      model = catalogue.defaultModel;
    }
    const checked = checkedImages(request.message?.images ?? [], document.limits, model.images);
    if ("issues" in checked) {
      return http.invalid(context, turnRoute, checked.issues);
    }
    const accepted = await acceptTurn(pool, scope, conversationID, turnInput(request, checked.images), leaseSeconds, model.images);
    if (accepted.state !== "accepted") {
      const [status, outcome] = refusals[accepted.state];
      return http.fail(context, turnRoute, status, outcome);
    }
    const { entries } = accepted;
    const since = sinceLastMessage(entries);
    const call = { proxy: dependencies.proxy, model };
    const budget = { contextTokens: model.contextTokens, outputTokens: catalogue.outputTokens };
    const now = new Date();
    const assembleFrom: AssembleFrom = (historyStart) => assembleRequest({ ...accepted, historyStart }, document, admission.claims.promptVariables, now, budget);
    const modelRequest = { tools: document.clientTools, toolsDisabled: since.toolRounds >= maxToolRounds, maxOutputTokens: budget.outputTokens };
    const firstExchange = !entries.some((entry) => entry.content.kind === "assistantMessage");
    return sseResponse(async (send) => {
      send({ kind: "turn.started", turnID: accepted.turnID, expiresAt: accepted.expiresAt });
      const { result, historyStart } = await answerWithinContext(call, assembleFrom, accepted.historyStart, modelRequest, send, AbortSignal.timeout(dependencies.turnTimeoutMs));
      const settlement = await settleTurn(pool, scope, conversationID, accepted.turnID, result.content, movedStart(accepted, historyStart)).catch(() => undefined);
      if (!settlement) {
        http.record(context, turnRoute, 200, "internalError");
        return;
      }
      const ending = turnEnding(settlement, result);
      for (const event of ending.events) {
        send(event);
      }
      http.record(context, turnRoute, 200, ending.outcome);
      if (settlement === "stored" && firstExchange && result.content.kind === "assistantMessage") {
        void titleConversation(pool, scope, conversationID, call, { question: since.question, answer: result.content.text });
      }
    });
  });
}
