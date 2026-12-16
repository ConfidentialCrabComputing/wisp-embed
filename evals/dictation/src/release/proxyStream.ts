import { request as httpRequest } from "node:http";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { z } from "zod";

export interface ProxyTarget {
  url: string;
  authorization: string;
  model: string;
  routerRepo: string;
  answerIdleMs?: number;
}

const defaultAnswerIdleMs = 60_000;

export interface DeltaMark {
  at: number;
  length: number;
}

export interface StreamTimings {
  startedAt: number;
  headersAt: number | null;
  firstDeltaAt: number | null;
  requestEndAt: number | null;
  finalLineAt: number | null;
  endAt: number | null;
  bytesSent: number;
  drains: number;
  maxWriteWaitMs: number;
}

export type ProxyOutcome =
  | { kind: "done"; text: string; model: string; provider: string; upstreamModel: string; router: { repo: string; tag: string; digest: string }; usage: { seconds: number; cost: number } }
  | { kind: "error"; code: string; message: string; usage: unknown }
  | { kind: "status"; status: number; body: string }
  | { kind: "network"; message: string };

export interface ProxyStreamResult {
  outcome: ProxyOutcome;
  text: string;
  deltas: DeltaMark[];
  timings: StreamTimings;
}

const doneSchema = z.looseObject({
  type: z.literal("done"),
  text: z.string(),
  model: z.string(),
  provider: z.string(),
  upstreamModel: z.string(),
  router: z.looseObject({ repo: z.string(), tag: z.string(), digest: z.string() }),
  usage: z.looseObject({ seconds: z.number(), cost: z.number() }),
});

const errorSchema = z.looseObject({ type: z.literal("error"), code: z.string(), message: z.string().default(""), usage: z.unknown().optional() });

const expectedProvider = "tinfoil";

const deltaSchema = z.looseObject({ type: z.literal("delta"), delta: z.string() });

const maxStatusBodyBytes = 4096;

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function openRequest(target: ProxyTarget, signal: AbortSignal): ClientRequest {
  const url = new URL(`${target.url}/v1/audio/transcriptions/realtime?model=${encodeURIComponent(target.model)}`);
  let send = httpRequest;
  if (url.protocol === "https:") {
    send = httpsRequest;
  }
  return send(url, { method: "POST", headers: { "x-wisp-proxy-auth": target.authorization, "content-type": "application/octet-stream", accept: "application/x-ndjson" }, signal });
}

function writable(request: ClientRequest): Promise<void> {
  return new Promise((resolve) => {
    const settle = () => {
      request.off("drain", settle);
      request.off("close", settle);
      resolve();
    };
    request.on("drain", settle);
    request.on("close", settle);
  });
}

/*
 * Streams PCM chunks to wisp-proxy's realtime route in one POST and reads its
 * NDJSON answer at the same time. It waits for drain whenever a write is
 * refused, so timings show the gateway's backpressure, and it stops writing
 * as soon as the answer ends. The outcome is the terminal line, the JSON of a
 * non-200 status, or a network failure; it never throws.
 */
export async function streamToProxy(target: ProxyTarget, chunks: AsyncIterable<Buffer>, now: () => number, onDelta?: (text: string) => void): Promise<ProxyStreamResult> {
  const aborting = new AbortController();
  const timings: StreamTimings = { startedAt: now(), headersAt: null, firstDeltaAt: null, requestEndAt: null, finalLineAt: null, endAt: null, bytesSent: 0, drains: 0, maxWriteWaitMs: 0 };
  const deltas: DeltaMark[] = [];
  let text = "";
  let outcome: ProxyOutcome | undefined;
  let answerEnded = false;
  const request = openRequest(target, aborting.signal);
  const idleMs = target.answerIdleMs ?? defaultAnswerIdleMs;
  let idle: NodeJS.Timeout | undefined;
  let settle: () => void = () => undefined;
  const arm = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      outcome ??= { kind: "network", message: `No traffic for ${idleMs} ms` };
      answerEnded = true;
      aborting.abort();
      settle();
    }, idleMs);
  };
  const answered = new Promise<void>((resolve) => {
    settle = resolve;
    arm();
    request.on("error", (error) => {
      outcome ??= { kind: "network", message: String(error).slice(0, 300) };
      answerEnded = true;
      resolve();
    });
    request.on("response", (response: IncomingMessage) => {
      timings.headersAt = now();
      arm();
      let pending = "";
      let statusBody = "";
      const handleLine = (raw: string) => {
        const line = raw.trim();
        if (line === "") {
          return;
        }
        const event = parseLine(line);
        const delta = deltaSchema.safeParse(event);
        if (delta.success) {
          timings.firstDeltaAt ??= now();
          deltas.push({ at: now(), length: delta.data.delta.length });
          text += delta.data.delta;
          onDelta?.(delta.data.delta);
          return;
        }
        const done = doneSchema.safeParse(event);
        if (done.success) {
          timings.finalLineAt = now();
          if (done.data.model !== target.model || done.data.provider !== expectedProvider || done.data.upstreamModel !== target.model || done.data.router.repo !== target.routerRepo) {
            outcome = { kind: "error", code: "unexpectedRoute", message: `${done.data.provider}/${done.data.model}/${done.data.upstreamModel} via ${done.data.router.repo}`, usage: done.data.usage };
            return;
          }
          outcome = { kind: "done", text: done.data.text, model: done.data.model, provider: done.data.provider, upstreamModel: done.data.upstreamModel, router: done.data.router, usage: done.data.usage };
          return;
        }
        const failed = errorSchema.safeParse(event);
        if (failed.success) {
          timings.finalLineAt = now();
          outcome = { kind: "error", code: failed.data.code, message: failed.data.message, usage: failed.data.usage };
        }
      };
      response.setEncoding("utf8");
      response.on("data", (piece: string) => {
        arm();
        if (response.statusCode !== 200) {
          statusBody = `${statusBody}${piece}`.slice(0, maxStatusBodyBytes);
          return;
        }
        pending += piece;
        let newline = pending.indexOf("\n");
        while (newline >= 0) {
          handleLine(pending.slice(0, newline));
          pending = pending.slice(newline + 1);
          newline = pending.indexOf("\n");
        }
      });
      response.on("end", () => {
        timings.endAt = now();
        if (response.statusCode === 200) {
          handleLine(pending);
        } else {
          outcome = { kind: "status", status: response.statusCode ?? 0, body: statusBody };
        }
        outcome ??= { kind: "network", message: "The answer ended without a terminal line" };
        answerEnded = true;
        resolve();
      });
      response.on("error", (error) => {
        outcome ??= { kind: "network", message: String(error).slice(0, 300) };
        answerEnded = true;
        resolve();
      });
    });
  });
  for await (const chunk of chunks) {
    if (answerEnded) {
      break;
    }
    timings.bytesSent += chunk.length;
    arm();
    if (!request.write(chunk)) {
      timings.drains += 1;
      const waitStarted = now();
      await Promise.race([answered, writable(request)]);
      timings.maxWriteWaitMs = Math.max(timings.maxWriteWaitMs, now() - waitStarted);
    }
  }
  if (!answerEnded) {
    request.end();
    timings.requestEndAt = now();
  }
  await answered;
  clearTimeout(idle);
  aborting.abort();
  return { outcome: outcome ?? { kind: "network", message: "No answer" }, text, deltas, timings };
}
