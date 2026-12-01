import { maxEventPlaintext } from "@usewisp/embed-protocol/channelConstants";
import { openResponseFrame } from "@usewisp/embed-protocol/channelFrames";
import { afterEach, describe, expect, it } from "vitest";
import { startHarness, until } from "../helpers/channelHarness.js";
import type { Harness } from "../helpers/channelHarness.js";
import { exchange, openChannel, postFrame, readReply, sealFrame, sseItems } from "../helpers/fakeEnclave.js";
import type { TestChannel } from "../helpers/fakeEnclave.js";

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function post(channel: TestChannel, counter: number, path: string, signal?: AbortSignal): Promise<Response> {
  return postFrame(channel, await sealFrame(channel, counter, { method: "GET", path, headers: {} }), { signal });
}

describe("the sealed response stream", () => {
  it("sends the outer headers while the router is still blocked", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const response = await post(channel, 0, "/blocked");
    expect([response.status, response.headers.get("content-type"), response.headers.get("cache-control")]).toEqual([200, "text/event-stream", "no-store"]);
    expect(harness.controls.calls).toEqual([{ method: "GET", path: "/blocked" }]);
    harness.controls.blocked.open();
    const reply = await readReply(channel, 0, response);
    expect([reply.head.status, reply.text, reply.fin, reply.frames.length]).toEqual([200, "released", true, 1]);
  });

  it("sends a comment line whenever KEEPALIVE passed since the last write", async () => {
    harness = await startHarness({ timing: { keepaliveMs: 100, coalesceMs: 10 } });
    const channel = await openChannel(harness.url);
    const response = await post(channel, 0, "/stream");
    await until(() => harness?.controls.streams.length === 1);
    harness.controls.streams[0]?.push("before the silence");
    const items = sseItems(response);
    const first = await items.next();
    expect(first.value?.kind).toBe("data");
    const started = performance.now();
    const silent = [await items.next(), await items.next()];
    expect(silent.map((item) => item.value?.kind)).toEqual(["comment", "comment"]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(150);
    harness.controls.streams[0]?.push("after the silence");
    harness.controls.streams[0]?.close();
    const rest = [];
    for await (const item of items) {
      rest.push(item.kind);
    }
    expect(rest).toEqual(["data"]);
  });

  it("keeps sending comments, and the event loop free, while the router's body yields only empty chunks", async () => {
    const empty = { fetch: () => new Response(new ReadableStream<Uint8Array>({ pull: (controller) => controller.enqueue(new Uint8Array(0)) }), { headers: { "content-type": "text/event-stream" } }) };
    harness = await startHarness({ inner: empty, timing: { keepaliveMs: 100, coalesceMs: 10 } });
    const channel = await openChannel(harness.url);
    let ticks = 0;
    const ticking = setInterval(() => (ticks += 1), 10);
    const controller = new AbortController();
    const items = sseItems(await post(channel, 0, "/empty", controller.signal));
    const seen = [await items.next(), await items.next()];
    clearInterval(ticking);
    controller.abort();
    expect([seen.map((item) => item.value?.kind), ticks > 5]).toEqual([["comment", "comment"], true]);
  });

  it("sends comments while the router is blocked before its answer", async () => {
    harness = await startHarness({ timing: { keepaliveMs: 50 } });
    const channel = await openChannel(harness.url);
    const response = await post(channel, 0, "/blocked");
    await sleep(180);
    harness.controls.blocked.open();
    const reply = await readReply(channel, 0, response);
    expect(reply.comments.length).toBeGreaterThanOrEqual(2);
    expect(reply.text).toBe("released");
  });

  it("coalesces body bytes for COALESCE from the first buffered byte, not from the last", async () => {
    harness = await startHarness({ timing: { coalesceMs: 100 } });
    const channel = await openChannel(harness.url);
    const response = await post(channel, 0, "/stream");
    await until(() => harness?.controls.streams.length === 1);
    const stream = harness.controls.streams[0];
    const replying = readReply(channel, 0, response);
    let sent = "";
    for (let index = 0; index < 25; index += 1) {
      stream?.push(`${index};`);
      sent += `${index};`;
      await sleep(20);
    }
    stream?.close();
    const reply = await replying;
    expect(reply.text).toBe(sent);
    expect(reply.frames.length).toBeGreaterThanOrEqual(4);
    expect(reply.frames.length).toBeLessThanOrEqual(10);
    expect(reply.frames.filter((frame) => frame.fin).length).toBe(1);
    expect(reply.frames.at(-1)?.fin).toBe(true);
  });

  it("starts COALESCE at the first body byte, however long after the head or an empty chunk it comes", async () => {
    harness = await startHarness({ timing: { coalesceMs: 100 } });
    const channel = await openChannel(harness.url);
    const response = await post(channel, 0, "/stream");
    await until(() => harness?.controls.streams.length === 1);
    const stream = harness.controls.streams[0];
    const replying = readReply(channel, 0, response);
    stream?.push("");
    await sleep(250);
    stream?.push("first;");
    await sleep(30);
    stream?.push("second;");
    await sleep(200);
    stream?.close();
    const reply = await replying;
    expect(reply.frames.map((frame) => Buffer.from(frame.body).toString("utf8"))).toEqual(["first;second;", ""]);
  });

  it("puts the head and the first bytes in frame 0 and sends FIN at once when the body ends", async () => {
    harness = await startHarness({ timing: { coalesceMs: 5000 } });
    const channel = await openChannel(harness.url);
    const started = performance.now();
    const reply = await exchange(channel, 0, { method: "GET", path: "/echo/fin", headers: {} });
    expect(performance.now() - started).toBeLessThan(2000);
    expect(reply.frames.length).toBe(1);
    expect([reply.head.status, reply.fin]).toEqual([200, true]);
  });

  it("sends a separate FIN frame when the body ends after its last bytes were sealed", async () => {
    harness = await startHarness({ timing: { coalesceMs: 20 } });
    const channel = await openChannel(harness.url);
    const response = await post(channel, 0, "/stream");
    await until(() => harness?.controls.streams.length === 1);
    const replying = readReply(channel, 0, response);
    harness.controls.streams[0]?.push("delta");
    await sleep(120);
    harness.controls.streams[0]?.close();
    const reply = await replying;
    expect(reply.frames.map((frame) => [Buffer.from(frame.body).toString(), frame.fin])).toEqual([
      ["delta", false],
      ["", true],
    ]);
    expect(reply.head.headers["content-type"]).toBe("text/event-stream");
  });

  it("splits a body over frames so that no padded plaintext exceeds MAX_EVENT", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const length = 3 * maxEventPlaintext + 123;
    const reply = await exchange(channel, 0, { method: "GET", path: `/big/${length}`, headers: {} });
    expect(reply.body.length).toBe(length);
    expect(reply.body.every((byte, index) => byte === index % 251)).toBe(true);
    expect(reply.frames.slice(0, 3).map((frame) => frame.sealedLength)).toEqual([maxEventPlaintext + 16, maxEventPlaintext + 16, maxEventPlaintext + 16]);
    expect(reply.frames.every((frame) => frame.sealedLength <= maxEventPlaintext + 16)).toBe(true);
    expect(reply.frames.map((frame) => frame.fin).indexOf(true)).toBe(reply.frames.length - 1);
    expect(reply.head.headers["content-type"]).toBe("application/octet-stream");
  });

  it("cancels the router's body when the client aborts", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const abort = new AbortController();
    const response = await post(channel, 0, "/stream", abort.signal);
    const items = sseItems(response);
    await until(() => harness?.controls.streams.length === 1);
    harness.controls.streams[0]?.push("first");
    expect((await items.next()).value?.kind).toBe("data");
    abort.abort();
    await until(() => harness?.controls.streams[0]?.cancelled === true);
    await until(() => harness?.logs.some((record) => record.route === "tunnel") === true);
  });

  it("cancels the router's body when the client left while the router was blocked", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const abort = new AbortController();
    await post(channel, 0, "/blocked-stream", abort.signal);
    abort.abort();
    await sleep(50);
    harness.controls.blocked.open();
    await until(() => harness?.controls.streams[0]?.cancelled === true);
  });

  it("ends the stream without FIN when the router's body fails after acceptance", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const reply = await readReply(channel, 0, await post(channel, 0, "/fail"));
    expect(reply.fin).toBe(false);
    expect(reply.frames.every((frame) => !frame.fin)).toBe(true);
  });

  it("ends the stream without any frame when the router itself fails", async () => {
    harness = await startHarness({ inner: { fetch: () => Promise.reject(new Error("The router failed")) } });
    const channel = await openChannel(harness.url);
    const reply = await readReply(channel, 0, await post(channel, 0, "/anything"));
    expect([reply.frames.length, reply.fin]).toEqual([0, false]);
    await until(() => harness?.logs.some((record) => record.route === "tunnel" && record.status === 200) === true);
  });

  it("ends the stream without any frame when the router's head cannot fit in one", async () => {
    const head = { "x-large": "a".repeat(maxEventPlaintext) };
    harness = await startHarness({ inner: { fetch: () => new Response("body", { headers: head }) } });
    const channel = await openChannel(harness.url);
    const reply = await readReply(channel, 0, await post(channel, 0, "/anything"));
    expect([reply.frames.length, reply.fin]).toEqual([0, false]);
  });

  it("does not open a frame under another counter or out of order", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const response = await post(channel, 4, "/echo/order");
    const values: string[] = [];
    for await (const item of sseItems(response)) {
      if (item.kind === "data") {
        values.push(item.value);
      }
    }
    expect(await openResponseFrame(channel.keys.enclaveToClient, 5, 0, values[0] ?? "")).toBeUndefined();
    expect(await openResponseFrame(channel.keys.enclaveToClient, 4, 1, values[0] ?? "")).toBeUndefined();
    expect(await openResponseFrame(channel.keys.enclaveToClient, 4, 0, values[0] ?? "")).toBeDefined();
  });
});
