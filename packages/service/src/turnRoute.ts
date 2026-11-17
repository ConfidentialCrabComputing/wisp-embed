import { sseFrame } from "@wisp-embed/protocol/sse";
import { turnRequestSchema } from "@wisp-embed/protocol/turn";
import type { TurnFailureReason } from "@wisp-embed/protocol/turn";
import type { Hono } from "hono";
import type { AssistantDocument } from "./assistantDocument.js";
import { reconcileWithdrawnModels } from "./assistants.js";
import { preflight, requireSessionToken, varyOnOrigin } from "./browserAccess.js";
import type { Catalogue } from "./catalogue.js";
import type { Queryable } from "./database.js";
import type { Environment, Http } from "./http.js";
import type { Outcome } from "./log.js";
import { streamModel, TurnFailure } from "./modelStream.js";
import type { ModelCall, ModelMessage, ProxySettings } from "./modelStream.js";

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

function variableValue(promptVariables: Record<string, string>, name: string): string {
  if (!Object.hasOwn(promptVariables, name)) {
    return "";
  }
  return promptVariables[name] ?? "";
}

function turnMessages(document: AssistantDocument, promptVariables: Record<string, string>, text: string): ModelMessage[] {
  const messages: ModelMessage[] = [{ role: "system", content: document.prompt.template }];
  if (document.prompt.variables.length > 0) {
    const resolved = Object.fromEntries(document.prompt.variables.map((name) => [name, variableValue(promptVariables, name)]));
    messages.push({ role: "system", content: `Prompt Variables of this conversation, as JSON: ${JSON.stringify(resolved)}` });
  }
  messages.push({ role: "user", content: text });
  return messages;
}

async function runTurn(call: ModelCall, messages: ModelMessage[], send: Send, signal: AbortSignal): Promise<Outcome> {
  let outcome: Outcome = "completed";
  try {
    for await (const delta of streamModel(call, messages, signal)) {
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

export function registerTurnRoute(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: Queryable; sessionTokenKey: Buffer; catalogue: Catalogue; proxy: ProxySettings },
): void {
  app.options(turnRoute, preflight(http, dependencies, turnRoute));
  app.post(turnRoute, varyOnOrigin, requireSessionToken(http, dependencies, turnRoute), http.limitBody(turnRoute), async (context) => {
    const { claims, assistant } = context.get("admission");
    const document = assistant.document;
    if ((context.req.header("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      return http.fail(context, turnRoute, 415, "unsupportedMediaType");
    }
    const request = await http.readBody(context, turnRoute, turnRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    let model = dependencies.catalogue.find(document.model);
    if (!model) {
      await reconcileWithdrawnModels(dependencies.pool, dependencies.catalogue, assistant.assistantID);
      model = dependencies.catalogue.defaultModel;
    }
    const call = { proxy: dependencies.proxy, model };
    const messages = turnMessages(document, claims.promptVariables, request.message.text);
    return sseResponse(async (send, signal) => {
      http.record(context, turnRoute, 200, await runTurn(call, messages, send, signal));
    });
  });
}
