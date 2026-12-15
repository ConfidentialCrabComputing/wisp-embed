import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { ProxySettings } from "../src/modelStream.js";
import { openRealtime } from "../src/realtimeProxy.js";
import type { RealtimeCall, RealtimeUpstream } from "../src/realtimeProxy.js";

const model = { modelID: "voxtral-mini-4b-realtime", provider: "tinfoil", upstreamModel: "voxtral-mini-4b-realtime" };
const done = { type: "done", text: "Bonjour", model: model.modelID, provider: model.provider, upstreamModel: model.upstreamModel, router: { repo: "tinfoilsh/confidential-model-router", tag: "v0.0.184", digest: "9491" }, usage: { seconds: 1.2, cost: 0.002 } };

type Handler = (incoming: IncomingMessage, response: ServerResponse) => void;

let server: Server | undefined;

async function proxyWith(handler: Handler, attested = true): Promise<ProxySettings> {
  server = createServer(handler);
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    proxyURL: `http://127.0.0.1:${port}`,
    authorization: "Bearer service",
    stallTimeoutMs: 1000,
    cacheKeySecret: Buffer.alloc(32),
    assertProxyAttested: () => {
      if (!attested) {
        throw new Error("unattested");
      }
    },
  };
}

function call(proxy: ProxySettings, deltas: string[] = []): RealtimeCall {
  return { proxy, model, clerkOrganizationID: "org_1", onDelta: (delta) => deltas.push(delta), signal: new AbortController().signal };
}

function line(value: object): string {
  return `${JSON.stringify(value)}\n`;
}

async function accepted(proxy: ProxySettings, deltas: string[] = []): Promise<RealtimeUpstream> {
  const opening = await openRealtime(call(proxy, deltas));
  if (opening.kind !== "accepted") {
    throw new Error(`not accepted: ${opening.kind}`);
  }
  return opening.upstream;
}

function ndjson(response: ServerResponse): void {
  response.writeHead(200, { "content-type": "application/x-ndjson" });
  response.flushHeaders();
}

afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
  server = undefined;
});

describe("the realtime request to wisp-proxy", () => {
  it("keeps the path of the proxy URL", async () => {
    const paths: (string | undefined)[] = [];
    const proxy = await proxyWith((incoming, response) => {
      paths.push(incoming.url);
      response.writeHead(404).end();
    });
    expect((await openRealtime(call({ ...proxy, proxyURL: `${proxy.proxyURL}/gateway` }))).kind).toBe("unavailable");
    expect(paths).toEqual([`/gateway/v1/audio/transcriptions/realtime?model=${encodeURIComponent(model.modelID)}`]);
  });

  it("is accepted on 200 NDJSON before the audio ends, streams audio and deltas both ways, and ends with the done text after the commit", async () => {
    const received: Buffer[] = [];
    let seen: IncomingMessage | undefined;
    const proxy = await proxyWith((incoming, response) => {
      seen = incoming;
      ndjson(response);
      incoming.on("data", (part: Buffer) => {
        received.push(part);
        response.write(line({ type: "delta", delta: "Bon" }));
      });
      incoming.on("end", () => response.end(line(done)));
    });
    const deltas: string[] = [];
    const upstream = await accepted(proxy, deltas);
    await upstream.write(new Uint8Array(6400));
    await expect.poll(() => deltas.length).toBe(1);
    upstream.commit();
    await expect(upstream.outcome).resolves.toEqual({ kind: "done", text: "Bonjour" });
    expect(Buffer.concat(received).length).toBe(6400);
    expect(seen?.url).toBe("/v1/audio/transcriptions/realtime?model=voxtral-mini-4b-realtime");
    expect(seen?.headers).toMatchObject({ "x-wisp-proxy-auth": "Bearer service", "x-wisp-org": "org_1", "content-type": "application/octet-stream", accept: "application/x-ndjson" });
  });

  it.each<[string, (response: ServerResponse) => void]>([
    ["a done line before the commit", (response) => response.end(line(done))],
    ["an error line", (response) => response.end(line({ type: "error", code: "upstream_error", message: "x", usage: { seconds: 1, cost: 0.002 } }))],
    ["a malformed line", (response) => response.end("{not json\n")],
    ["an unknown line", (response) => response.end(line({ type: "other" }))],
    ["an answer that ends without a terminal line", (response) => response.end(line({ type: "delta", delta: "a" }))],
    ["a line over 256 KiB", (response) => response.write("x".repeat(300 * 1024))],
  ])("fails on %s", async (_label, answer) => {
    const proxy = await proxyWith((_incoming, response) => {
      ndjson(response);
      answer(response);
    });
    const upstream = await accepted(proxy);
    await expect(upstream.outcome).resolves.toEqual({ kind: "failed" });
  });

  it("fails on a done line that names another model, and on a second terminal line", async () => {
    let answer = line({ ...done, provider: "redpill" });
    const proxy = await proxyWith((incoming, response) => {
      ndjson(response);
      incoming.on("end", () => response.end(answer));
      incoming.resume();
    });
    const upstream = await accepted(proxy);
    upstream.commit();
    await expect(upstream.outcome).resolves.toEqual({ kind: "failed" });
    answer = line({ type: "error", code: "timeout" }) + line(done);
    const second = await accepted(proxy);
    second.commit();
    await expect(second.outcome).resolves.toEqual({ kind: "failed" });
    for (const after of [line(done), line({ type: "delta", delta: "x" }), "{not json\n", "trailing"]) {
      answer = line(done) + after;
      const trailing = await accepted(proxy);
      trailing.commit();
      await expect(trailing.outcome, after).resolves.toEqual({ kind: "failed" });
    }
    answer = line({ type: "delta", delta: "x".repeat(300 * 1024) }) + line(done);
    const oversized = await accepted(proxy);
    oversized.commit();
    await expect(oversized.outcome).resolves.toEqual({ kind: "failed" });
    answer = `\n${line({ type: "delta", delta: "Bon" })}  \n${line(done)}\n`;
    const blanks = await accepted(proxy);
    blanks.commit();
    await expect(blanks.outcome).resolves.toEqual({ kind: "done", text: "Bonjour" });
  });

  it.each<[string, number, object, string]>([
    ["unavailable on a rate limit", 429, { code: "rate_limited" }, "unavailable"],
    ["unavailable on an unverified provider", 503, { code: "unverified" }, "unavailable"],
    ["unavailable on a timeout", 504, { code: "timeout" }, "unavailable"],
    ["unavailable on a redirect", 302, {}, "unavailable"],
    ["unavailable on a 200 that is not NDJSON", 200, {}, "unavailable"],
  ])("is %s", async (_label, status, body, kind) => {
    const proxy = await proxyWith((incoming, response) => {
      incoming.resume();
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
    expect((await openRealtime(call(proxy))).kind).toBe(kind);
  });

  it("opens nothing on an unattested proxy or an unreachable one", async () => {
    let requests = 0;
    const proxy = await proxyWith(() => {
      requests += 1;
    }, false);
    expect((await openRealtime(call(proxy))).kind).toBe("unavailable");
    expect(requests).toBe(0);
    expect((await openRealtime(call({ ...proxy, proxyURL: "http://127.0.0.1:1", assertProxyAttested: () => undefined }))).kind).toBe("unavailable");
  });

  it("refuses audio after the commit or once aborted", async () => {
    const proxy = await proxyWith((incoming, response) => {
      ndjson(response);
      incoming.resume();
    });
    const upstream = await accepted(proxy);
    upstream.commit();
    await expect(upstream.write(new Uint8Array(2))).rejects.toThrow();
    const other = await accepted(proxy);
    other.abort();
    await expect(other.write(new Uint8Array(2))).rejects.toThrow();
    await expect(other.outcome).resolves.toEqual({ kind: "failed" });
  });
});
