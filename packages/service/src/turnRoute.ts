import { sseFrame } from "@wisp-embed/protocol/sse";
import { turnRequestSchema } from "@wisp-embed/protocol/turn";
import type { TurnFailureReason } from "@wisp-embed/protocol/turn";
import type { Hono } from "hono";
import type { AssistantDocument } from "./assistantDocument.js";
import { findDocumentForTurn } from "./assistants.js";
import type { Queryable } from "./database.js";
import { parseUUID } from "./fieldSchemas.js";
import type { Environment, Http } from "./http.js";
import type { Outcome } from "./log.js";
import { streamModel, TurnFailure } from "./modelStream.js";
import type { ModelSettings } from "./modelStream.js";

const turnRoute = "/v1/assistants/:assistantID/turns";

type UnsequencedEvent =
  | { kind: "text.delta"; text: string }
  | { kind: "turn.completed" }
  | { kind: "turn.failed"; failure: { reason: TurnFailureReason } };

type Send = (event: UnsequencedEvent) => Promise<void>;

const encoder = new TextEncoder();

/*
 * Answers with a server-sent event stream fed by produce. Each send waits
 * until the browser has taken the previous frames, so a slow reader slows the
 * model stream instead of filling memory. A browser that goes away cancels
 * the stream, which aborts the signal given to produce.
 */
function sseResponse(produce: (send: Send, signal: AbortSignal) => Promise<void>): Response {
  const controller = new AbortController();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  writer.closed.catch(() => controller.abort());
  let seq = 0;
  const send: Send = async (event) => {
    seq += 1;
    await writer.write(encoder.encode(sseFrame(String(seq), JSON.stringify({ seq, ...event })))).catch(() => controller.abort());
  };
  void produce(send, controller.signal)
    .catch(() => undefined)
    .finally(() => writer.close().catch(() => undefined));
  return new Response(readable, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
  });
}

async function runTurn(settings: ModelSettings, prompt: string, text: string, send: Send, signal: AbortSignal): Promise<Outcome> {
  let outcome: Outcome = "completed";
  try {
    for await (const delta of streamModel(settings, [{ role: "system", content: prompt }, { role: "user", content: text }], signal)) {
      await send({ kind: "text.delta", text: delta });
    }
    await send({ kind: "turn.completed" });
  } catch (error) {
    let reason: TurnFailureReason = "modelFailed";
    outcome = "internalError";
    if (error instanceof TurnFailure) {
      reason = error.reason;
      outcome = error.outcome;
    }
    await send({ kind: "turn.failed", failure: { reason } });
  }
  if (signal.aborted) {
    return "clientDisconnected";
  }
  return outcome;
}

export function registerTurnRoute(app: Hono<Environment>, http: Http, dependencies: { pool: Queryable; proxy: Omit<ModelSettings, "model"> }): void {
  app.post(turnRoute, http.limitBody(turnRoute), async (context) => {
    const assistantID = parseUUID(context.req.param("assistantID"));
    let document: AssistantDocument | undefined;
    if (assistantID) {
      document = await findDocumentForTurn(dependencies.pool, assistantID);
    }
    if (!document) {
      return http.fail(context, turnRoute, 404, "assistantNotFound");
    }
    if ((context.req.header("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      return http.fail(context, turnRoute, 415, "unsupportedMediaType");
    }
    const request = await http.readBody(context, turnRoute, turnRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const settings = { ...dependencies.proxy, model: document.model };
    const prompt = document.prompt.template;
    return sseResponse(async (send, signal) => {
      http.record(context, turnRoute, 200, await runTurn(settings, prompt, request.message.text, send, signal));
    });
  });
}
