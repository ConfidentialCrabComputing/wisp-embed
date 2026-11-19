import { sseFrame } from "@wisp-embed/protocol/sse";
import { turnRequestSchema } from "@wisp-embed/protocol/turn";
import type { TurnFailureReason } from "@wisp-embed/protocol/turn";
import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { findAssistant } from "./assistants.js";
import type { LogSink, Outcome } from "./log.js";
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

type Environment = { Variables: { started: number } };

export function createApp(settings: ModelSettings, log: LogSink): Hono<Environment> {
  const app = new Hono<Environment>();
  const logger = (context: Context<Environment>, route: string) => (status: number, outcome: Outcome) => {
    const started = context.get("started") ?? performance.now();
    log({ route, status, durationMs: Math.round(performance.now() - started), outcome });
  };
  const reject = (context: Context<Environment>, route: string, status: 400 | 404 | 413 | 415 | 500, outcome: Outcome) => {
    logger(context, route)(status, outcome);
    return context.json({ error: outcome }, status);
  };
  app.use(async (context, next) => {
    context.set("started", performance.now());
    await next();
  });
  const tooLarge = (context: Context<Environment>) => reject(context, turnRoute, 413, "payloadTooLarge");
  app.post(turnRoute, bodyLimit({ maxSize: 64 * 1024, onError: tooLarge }), async (context) => {
    const assistant = findAssistant(context.req.param("assistantID"));
    if (!assistant) {
      return reject(context, turnRoute, 404, "assistantNotFound");
    }
    if ((context.req.header("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      return reject(context, turnRoute, 415, "unsupportedMediaType");
    }
    const request = turnRequestSchema.safeParse(await context.req.json().catch(() => undefined));
    if (!request.success) {
      return reject(context, turnRoute, 400, "invalidRequest");
    }
    const finish = logger(context, turnRoute);
    return sseResponse(async (send, signal) => {
      finish(200, await runTurn(settings, assistant.prompt, request.data.message.text, send, signal));
    });
  });
  app.notFound((context) => reject(context, "unmatched", 404, "routeNotFound"));
  app.onError((_error, context) => reject(context, "unknown", 500, "internalError"));
  return app;
}
