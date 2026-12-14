import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import type { RawData, WebSocket } from "ws";
import { pcmBytesPerSecond } from "../src/realtime/pcm.js";
import { RealtimeError, roundedOrNull, runSession } from "../src/realtime/protocol.js";
import type { RealtimeErrorKind, RealtimeSocket } from "../src/realtime/protocol.js";
import { loadRealtimePreregistration } from "../src/realtime/preregistration.js";
import { tinfoilKey } from "../src/realtime/runtime.js";
import { classifyTinfoilError, connectTinfoil } from "../src/realtime/tinfoil.js";
import type { TinfoilConnection } from "../src/realtime/tinfoil.js";
import { demoPage } from "./page.js";

const maxChunkBytes = pcmBytesPerSecond;

export interface DemoSettings {
  port: number;
  token: string;
  model: string;
  connection: TinfoilConnection;
  classifyError: (error: unknown) => RealtimeErrorKind;
  now: () => number;
  sessionMarginMs: number;
  maxSessionSeconds: number;
}

export interface DemoServer {
  url: string;
  close: () => Promise<void>;
}

class AudioQueue implements AsyncIterable<Buffer> {
  private chunks: Buffer[] = [];
  private ended = false;
  private wake: (() => void) | undefined;

  push(chunk: Buffer): void {
    if (this.ended) {
      return;
    }
    this.chunks.push(chunk);
    this.wake?.();
  }

  end(): void {
    this.ended = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Buffer> {
    for (;;) {
      const chunk = this.chunks.shift();
      if (chunk) {
        yield chunk;
        continue;
      }
      if (this.ended) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = undefined;
    }
  }
}

function sameToken(given: string | null, expected: string): boolean {
  const left = Buffer.from(given ?? "");
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function allowed(request: IncomingMessage, settings: DemoSettings, origin: string): boolean {
  const url = new URL(request.url ?? "/", origin);
  return sameToken(url.searchParams.get("token"), settings.token) && request.headers.host === new URL(origin).host;
}

/*
 * Serves the local test page and bridges its microphone to one realtime
 * session at a time across every tab. Only 127.0.0.1 is bound; every request
 * needs the launch token and this host, and the WebSocket also this page's
 * Origin, so another site cannot drive it. A session ends at stop, at
 * maxSessionSeconds of audio, or at its deadline; binary messages must be
 * whole 16-bit samples of at most one second. Nothing is stored.
 */
export async function startDemoServer(settings: DemoSettings): Promise<DemoServer> {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: maxChunkBytes });
  const state = { active: false };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", origin);
    if (url.pathname !== "/" || !allowed(request, settings, origin)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'self'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; connect-src 'self'; worker-src blob:" }).end(demoPage(settings.token));
  });
  let origin = "http://127.0.0.1";
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", origin);
    if (url.pathname !== "/ws" || !allowed(request, settings, origin) || request.headers.origin !== origin) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (browser) => bridge(browser, settings, state));
  });
  await new Promise<void>((resolve) => server.listen(settings.port, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${origin}/?token=${settings.token}`,
    close: async () => {
      for (const client of sockets.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function bridge(browser: WebSocket, settings: DemoSettings, state: { active: boolean }): void {
  let queue: AudioQueue | undefined;
  let upstream: RealtimeSocket | undefined;
  let bytes = 0;
  const reply = (message: object) => {
    if (browser.readyState === browser.OPEN) {
      browser.send(JSON.stringify(message));
    }
  };
  const start = async () => {
    if (state.active) {
      reply({ type: "error", kind: "busy" });
      return;
    }
    state.active = true;
    const audio = new AudioQueue();
    queue = audio;
    bytes = 0;
    try {
      const opened = await settings.connection.open();
      if (browser.readyState !== browser.OPEN) {
        opened.socket.close();
        return;
      }
      upstream = opened.socket;
      const result = await runSession(opened.socket, audio, {
        model: settings.model,
        timeoutMs: settings.maxSessionSeconds * 1000 + settings.sessionMarginMs,
        now: settings.now,
        startedAt: opened.invokedAt,
        classifyError: settings.classifyError,
        onDelta: (delta) => reply({ type: "delta", delta }),
      });
      reply({ type: "done", text: result.text, endToDoneMs: Math.round(result.endToDoneMs), firstDeltaMs: roundedOrNull(result.firstDeltaMs) });
    } catch (error) {
      let kind = "failed";
      if (error instanceof RealtimeError) {
        kind = error.kind;
      }
      reply({ type: "error", kind });
    } finally {
      upstream = undefined;
      audio.end();
      state.active = false;
      queue = undefined;
    }
  };
  browser.on("message", (data: RawData, isBinary: boolean) => {
    if (isBinary) {
      const chunk = Buffer.from(data as Buffer);
      if (!queue || chunk.length === 0 || chunk.length % 2 !== 0) {
        return;
      }
      bytes += chunk.length;
      queue.push(chunk);
      if (bytes >= settings.maxSessionSeconds * pcmBytesPerSecond) {
        queue.end();
      }
      return;
    }
    const type = String(data);
    if (type === JSON.stringify({ type: "start" }) && !queue) {
      void start();
    }
    if (type === JSON.stringify({ type: "stop" })) {
      queue?.end();
    }
  });
  const leave = () => {
    queue?.end();
    upstream?.close();
  };
  browser.on("close", leave);
  browser.on("error", leave);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apiKey = tinfoilKey(process.env, process.version, process.versions.openssl);
  const { preregistration } = loadRealtimePreregistration(path.join(import.meta.dirname, "..", "preregistration-realtime.json"));
  const now = () => performance.now();
  const connection = await connectTinfoil({ apiKey, model: preregistration.model, routerRepo: preregistration.routerRepo, now });
  const demo = await startDemoServer({ port: Number(process.env.DEMO_PORT ?? 4318), token: randomBytes(16).toString("hex"), model: preregistration.model, connection, classifyError: classifyTinfoilError, now, sessionMarginMs: preregistration.sessionMarginMs, maxSessionSeconds: 120 });
  console.log(`Verified ${connection.verification.configRepo} ${connection.verification.codeTag ?? ""} on ${connection.verification.host}.\nOpen ${demo.url} in Chrome. Ctrl-C to stop.`);
}
