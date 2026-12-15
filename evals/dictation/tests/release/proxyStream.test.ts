import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { streamToProxy } from "../../src/release/proxyStream.js";

let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
  server = undefined;
});

async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  server = createServer(handler);
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server?.address() as AddressInfo).port}`;
}

async function* chunks(count: number, size = 6400, gapMs = 0): AsyncGenerator<Buffer> {
  for (let index = 0; index < count; index += 1) {
    if (gapMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, gapMs));
    }
    yield Buffer.alloc(size, index);
  }
}

const done = { type: "done", text: "hello world", model: "voxtral-mini-4b-realtime", provider: "tinfoil", upstreamModel: "voxtral-mini-4b-realtime", router: { repo: "tinfoilsh/confidential-model-router", tag: "v1", digest: "abc" }, usage: { seconds: 1, cost: 0.002 } };

describe("streamToProxy", () => {
  it("reads deltas while the body still streams, then the done line", async () => {
    const seen: { auth: string | undefined; bytes: number } = { auth: undefined, bytes: 0 };
    const url = await serve((request, response) => {
      seen.auth = request.headers["x-wisp-proxy-auth"] as string;
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.write(`${JSON.stringify({ type: "delta", delta: "hello" })}\n\n`);
      request.on("data", (piece: Buffer) => {
        seen.bytes += piece.length;
      });
      request.on("end", () => {
        response.write(`not json\n${JSON.stringify({ type: "delta", delta: " world" })}\n`);
        response.end(`${JSON.stringify(done)}\n`);
      });
    });
    const deltas: string[] = [];
    const result = await streamToProxy({ url, authorization: "Bearer secret", model: "voxtral-mini-4b-realtime", routerRepo: "tinfoilsh/confidential-model-router" }, chunks(5, 6400, 30), () => performance.now(), (delta) => deltas.push(delta));
    expect(result.outcome).toMatchObject({ kind: "done", text: "hello world", router: { tag: "v1" } });
    expect(deltas).toEqual(["hello", " world"]);
    expect([seen.auth, seen.bytes, result.timings.bytesSent]).toEqual(["Bearer secret", 32_000, 32_000]);
    expect(result.timings.headersAt ?? Infinity).toBeLessThan(result.timings.requestEndAt ?? 0);
    expect(result.timings.finalLineAt).not.toBeNull();
  });

  it("keeps the JSON of a refused request as a status outcome", async () => {
    const url = await serve((request, response) => {
      request.resume();
      response.writeHead(503, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: "unverified" }));
    });
    const result = await streamToProxy({ url, authorization: "Bearer x", model: "m", routerRepo: "tinfoilsh/confidential-model-router" }, chunks(1), () => performance.now());
    expect(result.outcome).toEqual({ kind: "status", status: 503, body: '{"code":"unverified"}' });
  });

  it("keeps an error line and stops writing once the answer ended", async () => {
    const url = await serve((request, response) => {
      response.writeHead(200);
      response.end(`${JSON.stringify({ type: "error", code: "timeout", message: "no audio", usage: { seconds: 2, cost: 0.002 } })}\n`);
      request.resume();
    });
    const slow = async function* () {
      yield Buffer.alloc(6400);
      await new Promise((resolve) => setTimeout(resolve, 100));
      yield Buffer.alloc(6400);
    };
    const result = await streamToProxy({ url, authorization: "Bearer x", model: "m", routerRepo: "tinfoilsh/confidential-model-router" }, slow(), () => performance.now());
    expect(result.outcome).toMatchObject({ kind: "error", code: "timeout", message: "no audio" });
  });

  it("reports an answer cut before its terminal line, and a refused connection", async () => {
    const url = await serve((request, response) => {
      request.resume();
      response.writeHead(200);
      response.end(`${JSON.stringify({ type: "delta", delta: "partial" })}\n`);
    });
    const cut = await streamToProxy({ url, authorization: "Bearer x", model: "m", routerRepo: "tinfoilsh/confidential-model-router" }, chunks(1), () => performance.now());
    expect(cut.outcome).toEqual({ kind: "network", message: "The answer ended without a terminal line" });
    expect(cut.text).toBe("partial");
    const refused = await streamToProxy({ url: "http://127.0.0.1:9", authorization: "Bearer x", model: "m", routerRepo: "tinfoilsh/confidential-model-router" }, chunks(1), () => performance.now());
    expect(refused.outcome.kind).toBe("network");
  });

  it("reads a last line with no newline, refuses another route, and keeps an error line with no usage", async () => {
    const target = { authorization: "Bearer x", model: "voxtral-mini-4b-realtime", routerRepo: "tinfoilsh/confidential-model-router" };
    let answer = JSON.stringify(done);
    const url = await serve((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(200);
        response.end(answer);
      });
    });
    expect((await streamToProxy({ url, ...target }, chunks(1), () => performance.now())).outcome).toMatchObject({ kind: "done", text: "hello world" });
    answer = `${JSON.stringify({ ...done, provider: "other" })}\n`;
    expect((await streamToProxy({ url, ...target }, chunks(1), () => performance.now())).outcome).toMatchObject({ kind: "error", code: "unexpectedRoute", message: "other/voxtral-mini-4b-realtime/voxtral-mini-4b-realtime via tinfoilsh/confidential-model-router" });
    answer = `${JSON.stringify({ ...done, router: { ...done.router, repo: "someone/router" } })}\n`;
    expect((await streamToProxy({ url, ...target }, chunks(1), () => performance.now())).outcome).toMatchObject({ kind: "error", code: "unexpectedRoute" });
    answer = `${JSON.stringify({ type: "error", code: "upstreamClosed" })}\n`;
    expect((await streamToProxy({ url, ...target }, chunks(1), () => performance.now())).outcome).toMatchObject({ kind: "error", code: "upstreamClosed", message: "" });
  });

  it("ends with a network outcome when the answer stays silent", async () => {
    const url = await serve((request, response) => {
      request.resume();
      response.writeHead(200);
      response.flushHeaders();
    });
    const result = await streamToProxy({ url, authorization: "Bearer x", model: "voxtral-mini-4b-realtime", routerRepo: "tinfoilsh/confidential-model-router", answerIdleMs: 300 }, chunks(1), () => performance.now());
    expect(result.outcome).toEqual({ kind: "network", message: "No traffic for 300 ms" });
  });

  it("keeps a stream open while audio still goes out, even with no answer yet", async () => {
    const url = await serve((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(200);
        response.end(`${JSON.stringify(done)}\n`);
      });
    });
    const result = await streamToProxy({ url, authorization: "Bearer x", model: "voxtral-mini-4b-realtime", routerRepo: "tinfoilsh/confidential-model-router", answerIdleMs: 300 }, chunks(8, 6400, 100), () => performance.now());
    expect(result.outcome).toMatchObject({ kind: "done" });
  });

  it("waits for drain when the server reads slowly", async () => {
    const url = await serve((request, response) => {
      request.pause();
      setTimeout(() => {
        request.resume();
        request.on("end", () => {
          response.writeHead(200);
          response.end(`${JSON.stringify(done)}\n`);
        });
      }, 200);
    });
    const result = await streamToProxy({ url, authorization: "Bearer x", model: "voxtral-mini-4b-realtime", routerRepo: "tinfoilsh/confidential-model-router" }, chunks(400, 64_000), () => performance.now());
    expect(result.outcome.kind).toBe("done");
    expect(result.timings.drains).toBeGreaterThan(0);
  });

  it("leaves no drain listener behind after many drains", async () => {
    const warnings: string[] = [];
    const onWarning = (warning: Error) => warnings.push(warning.name);
    process.on("warning", onWarning);
    const url = await serve((request, response) => {
      request.on("data", () => {
        request.pause();
        setTimeout(() => request.resume(), 5);
      });
      request.on("end", () => {
        response.writeHead(200);
        response.end(`${JSON.stringify(done)}\n`);
      });
    });
    const result = await streamToProxy({ url, authorization: "Bearer x", model: "m", routerRepo: "tinfoilsh/confidential-model-router" }, chunks(200, 64_000), () => performance.now());
    await new Promise((resolve) => setImmediate(resolve));
    process.off("warning", onWarning);
    expect(result.timings.drains).toBeGreaterThan(10);
    expect(warnings).not.toContain("MaxListenersExceededWarning");
  });
});
