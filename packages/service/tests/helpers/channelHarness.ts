import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { createChannelRoutes } from "../../src/channelRoutes.js";
import type { ChannelLimits } from "../../src/channelRoutes.js";
import type { PumpTiming } from "../../src/framePump.js";
import type { ChannelLogRecord } from "../../src/log.js";
import type { InnerApp } from "../../src/tunnel.js";
import { fakeQuoteSource } from "./fakeEnclave.js";
import type { FakeQuotes } from "./fakeEnclave.js";

export interface Gate {
  opened: Promise<void>;
  open: () => void;
}

export function createGate(): Gate {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = () => resolve();
  });
  return { opened, open: () => open() };
}

export interface TestStream {
  push: (text: string) => void;
  close: () => void;
  fail: () => void;
  cancelled: boolean;
}

export interface InnerControls {
  calls: { method: string; path: string }[];
  blocked: Gate;
  streams: TestStream[];
}

export async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = performance.now();
  while (!condition()) {
    if (performance.now() - started > timeoutMs) {
      throw new Error("The condition did not hold in time");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function streamResponse(controls: InnerControls, first?: string): Response {
  const encoder = new TextEncoder();
  const stream: TestStream = { push: () => undefined, close: () => undefined, fail: () => undefined, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      stream.push = (text) => controller.enqueue(encoder.encode(text));
      stream.close = () => controller.close();
      stream.fail = () => controller.error(new Error("The inner body failed"));
      if (first !== undefined) {
        stream.push(first);
      }
    },
    cancel: () => {
      stream.cancelled = true;
    },
  });
  controls.streams.push(stream);
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function echoApp(controls: InnerControls): Hono {
  const app = new Hono();
  app.use(async (context, next) => {
    const url = new URL(context.req.url);
    controls.calls.push({ method: context.req.method, path: `${url.pathname}${url.search}` });
    await next();
  });
  app.all("/echo/*", async (context) => {
    const url = new URL(context.req.url);
    const headers = Object.fromEntries(context.req.raw.headers);
    return context.json({ method: context.req.method, path: `${url.pathname}${url.search}`, headers, body: await context.req.text() });
  });
  app.get("/blocked", async (context) => {
    await controls.blocked.opened;
    return context.text("released");
  });
  app.get("/blocked-stream", async () => {
    await controls.blocked.opened;
    return streamResponse(controls, "released");
  });
  app.get("/stream", () => streamResponse(controls));
  app.get("/big/:bytes", (context) => {
    const bytes = Uint8Array.from({ length: Number(context.req.param("bytes")) }, (_, index) => index % 251);
    return context.body(bytes, 200, { "content-type": "application/octet-stream" });
  });
  app.delete("/nothing", (context) => context.body(null, 204));
  app.get("/fail", () => {
    const response = streamResponse(controls, "partial");
    controls.streams.at(-1)?.fail();
    return response;
  });
  return app;
}

export interface HarnessOptions {
  limits?: Partial<ChannelLimits>;
  timing?: Partial<PumpTiming>;
  inner?: InnerApp;
  quotes?: FakeQuotes;
}

export interface Harness {
  url: string;
  clock: { now: number };
  logs: ChannelLogRecord[];
  quotes: FakeQuotes;
  controls: InnerControls;
  close: () => Promise<void>;
}

export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const controls: InnerControls = { calls: [], blocked: createGate(), streams: [] };
  const clock = { now: 0 };
  const logs: ChannelLogRecord[] = [];
  const quotes = options.quotes ?? fakeQuoteSource();
  const routes = createChannelRoutes(options.inner ?? echoApp(controls), {
    quoteSource: quotes,
    log: (record) => logs.push(record),
    limits: options.limits,
    timing: options.timing,
    now: () => clock.now,
  });
  const server = serve({ fetch: routes.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    clock,
    logs,
    quotes,
    controls,
    close: () =>
      new Promise<void>((resolve) => {
        controls.blocked.open();
        server.close(() => {
          routes.close();
          resolve();
        });
        if ("closeAllConnections" in server) {
          server.closeAllConnections();
        }
      }),
  };
}
