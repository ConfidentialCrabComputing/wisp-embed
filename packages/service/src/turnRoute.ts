import { sseFrame } from "@wisp-embed/protocol/sse";
import { turnRequestSchema } from "@wisp-embed/protocol/turn";
import type { TurnFailureReason } from "@wisp-embed/protocol/turn";
import type { Hono } from "hono";
import type pg from "pg";
import { reconcileWithdrawnModel } from "./assistants.js";
import { preflight, requireSessionToken, varyOnOrigin } from "./browserAccess.js";
import type { Catalogue } from "./catalogue.js";
import { acceptTurn, settleTurn } from "./conversations.js";
import type { Settlement } from "./conversations.js";
import type { EntryContent } from "./entryCodec.js";
import { parseUUID } from "./fieldSchemas.js";
import type { Environment, Http } from "./http.js";
import type { Outcome } from "./log.js";
import { streamModel, TurnFailure } from "./modelStream.js";
import type { ModelCall, ModelMessage, ProxySettings } from "./modelStream.js";
import { assembleRequest } from "./requestAssembly.js";
import type { Keyring } from "./rootKey.js";
import { provisionalTitle, titleConversation } from "./titles.js";

const turnRoute = "/v1/assistants/:assistantID/conversations/:conversationID/turns";
const maxQueuedBytes = 1024 * 1024;
const maxAnswerBytes = 1024 * 1024;
const leaseMarginSeconds = 30;

type UnsequencedEvent =
  | { kind: "turn.started"; turnID: string; expiresAt: string }
  | { kind: "text.delta"; text: string }
  | { kind: "turn.completed" }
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

async function runModel(call: ModelCall, messages: ModelMessage[], send: Send, timeoutMs: number): Promise<ModelResult> {
  let text = "";
  let answerBytes = 0;
  try {
    for await (const delta of streamModel(call, messages, AbortSignal.timeout(timeoutMs))) {
      text += delta;
      answerBytes += Buffer.byteLength(delta, "utf8");
      if (answerBytes > maxAnswerBytes) {
        throw new TurnFailure("modelFailed", "answerTooLong");
      }
      send({ kind: "text.delta", text: delta });
    }
    return { content: { kind: "assistantMessage", text }, outcome: "completed" };
  } catch (error) {
    if (error instanceof TurnFailure) {
      return { content: { kind: "turnFailed", reason: error.reason }, outcome: error.outcome };
    }
    return { content: { kind: "turnFailed", reason: "modelFailed" }, outcome: "internalError" };
  }
}

function turnEnding(settlement: Settlement, result: ModelResult): { terminal?: UnsequencedEvent; outcome: Outcome } {
  if (settlement === "deleted") {
    return { outcome: "conversationDeleted" };
  }
  if (settlement === "expired") {
    return { terminal: { kind: "turn.failed", failure: { reason: "turnExpired" } }, outcome: "turnExpired" };
  }
  if (result.content.kind === "turnFailed") {
    return { terminal: { kind: "turn.failed", failure: { reason: result.content.reason } }, outcome: result.outcome };
  }
  return { terminal: { kind: "turn.completed" }, outcome: result.outcome };
}

export function registerTurnRoute(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring; catalogue: Catalogue; proxy: ProxySettings; turnTimeoutMs: number },
): void {
  const { pool, catalogue } = dependencies;
  const leaseSeconds = Math.ceil(dependencies.turnTimeoutMs / 1000) + leaseMarginSeconds;
  app.options(turnRoute, preflight(http, dependencies, turnRoute, ["POST"]));
  app.post(turnRoute, varyOnOrigin, requireSessionToken(http, dependencies, turnRoute), http.limitBody(turnRoute), async (context) => {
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
    const accepted = await acceptTurn(pool, scope, conversationID, { text: request.message.text, provisionalTitle: provisionalTitle(request.message.text), leaseSeconds });
    if (accepted.state === "notFound") {
      return http.fail(context, turnRoute, 404, "conversationNotFound");
    }
    if (accepted.state === "busy") {
      return http.fail(context, turnRoute, 409, "turnInProgress");
    }
    const call = { proxy: dependencies.proxy, model };
    const messages = assembleRequest(document, admission.claims.promptVariables, accepted.history, request.message.text);
    const firstExchange = !accepted.history.some((entry) => entry.content.kind === "assistantMessage");
    return sseResponse(async (send) => {
      send({ kind: "turn.started", turnID: accepted.turnID, expiresAt: accepted.expiresAt });
      const result = await runModel(call, messages, send, dependencies.turnTimeoutMs);
      const settlement = await settleTurn(pool, scope, conversationID, accepted.turnID, result.content).catch(() => undefined);
      if (!settlement) {
        http.record(context, turnRoute, 200, "internalError");
        return;
      }
      const ending = turnEnding(settlement, result);
      if (ending.terminal) {
        send(ending.terminal);
      }
      http.record(context, turnRoute, 200, ending.outcome);
      if (settlement === "stored" && firstExchange && result.content.kind === "assistantMessage") {
        void titleConversation(pool, scope, conversationID, call, { question: request.message.text, answer: result.content.text });
      }
    });
  });
}
