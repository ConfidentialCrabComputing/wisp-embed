import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startDemoServer } from "../../realtime-demo/server.js";
import type { DemoServer } from "../../realtime-demo/server.js";
import { classifyTinfoilError } from "../../src/realtime/tinfoil.js";
import { fakeConnection, fakeSocket } from "./helpers/fakeRealtime.js";
import type { Behaviour, FakeSocket } from "./helpers/fakeRealtime.js";

let demo: DemoServer | undefined;
const maxSessionSeconds = 120;

afterEach(async () => {
  await demo?.close();
  demo = undefined;
});

async function start(behaviour: Behaviour = "transcribe") {
  const connection = fakeConnection(() => fakeSocket("Create a payment link.", behaviour));
  demo = await startDemoServer({ port: 0, token: "secret", model: "voxtral", connection, classifyError: classifyTinfoilError, now: () => performance.now(), sessionMarginMs: 1000, maxSessionSeconds });
  const url = new URL(demo.url);
  return { url, connection, origin: url.origin, ws: `ws://${url.host}/ws?token=secret` };
}

interface Browser {
  socket: WebSocket;
  messages: { type: string; delta?: string; text?: string; kind?: string }[];
  next: (type: string) => Promise<void>;
}

async function browser(address: string, origin: string): Promise<Browser> {
  const socket = new WebSocket(address, { origin });
  const messages: Browser["messages"] = [];
  const waiters: { type: string; resolve: () => void }[] = [];
  socket.on("message", (data) => {
    const message = JSON.parse(String(data)) as Browser["messages"][number];
    messages.push(message);
    for (const waiter of waiters.filter((candidate) => candidate.type === message.type)) {
      waiter.resolve();
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return { socket, messages, next: (type) => new Promise<void>((resolve) => waiters.push({ type, resolve })) };
}

function appended(socket: FakeSocket | undefined): number[] {
  return (socket?.sent ?? []).filter((event) => event.type === "input_audio_buffer.append").map((event) => Buffer.from(event.audio ?? "", "base64").length);
}

describe("the realtime demo server", () => {
  it("serves the page only with the launch token and this host, with the bypass banner", async () => {
    const { url, origin } = await start();
    const page = await fetch(url);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain("bypasses wisp-proxy, the Embed service, billing and the Wisp guarantee");
    expect(html).toContain('const token = "secret"');
    expect((await fetch(`${origin}/?token=wrong`)).status).toBe(404);
    expect((await fetch(`${origin}/other?token=secret`)).status).toBe(404);
    expect(url.hostname).toBe("127.0.0.1");
  });

  it("refuses a WebSocket from another origin or without the token", async () => {
    const { origin, ws } = await start();
    await expect(browser(ws, "https://evil.example")).rejects.toThrow("403");
    await expect(browser(ws.replace("secret", "wrong"), origin)).rejects.toThrow("403");
  });

  it("relays the audio, the deltas and the final text, and drops chunks that are not whole samples", async () => {
    const { connection, origin, ws } = await start();
    const client = await browser(ws, origin);
    client.socket.send(Buffer.alloc(8000));
    client.socket.send(JSON.stringify({ type: "start" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    client.socket.send(Buffer.alloc(8000));
    client.socket.send(Buffer.alloc(3));
    client.socket.send(Buffer.alloc(4000));
    const done = client.next("done");
    client.socket.send(JSON.stringify({ type: "stop" }));
    await done;
    expect(appended(connection.sockets[0])).toEqual([8000, 4000]);
    expect(client.messages.filter((message) => message.type === "delta").map((message) => message.delta).join("")).toBe(" Create a payment link.");
    expect(client.messages.at(-1)).toMatchObject({ type: "done", text: "Create a payment link." });
    client.socket.close();
  });

  it("survives a frame over the size limit", async () => {
    const { url, origin, ws } = await start();
    const client = await browser(ws, origin);
    const closed = new Promise<number>((resolve) => client.socket.once("close", (code) => resolve(code)));
    client.socket.send(Buffer.alloc(40000));
    expect(await closed).toBe(1009);
    expect((await fetch(url)).status).toBe(200);
  });

  it("closes the upstream socket when the tab leaves before it opens", async () => {
    const connection = fakeConnection(() => fakeSocket("never"));
    const slow = { ...connection, open: async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return connection.open();
    } };
    demo = await startDemoServer({ port: 0, token: "secret", model: "voxtral", connection: slow, classifyError: classifyTinfoilError, now: () => performance.now(), sessionMarginMs: 1000, maxSessionSeconds });
    const url = new URL(demo.url);
    const client = await browser(`ws://${url.host}/ws?token=secret`, url.origin);
    client.socket.send(JSON.stringify({ type: "start" }));
    client.socket.close();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(connection.sockets[0]?.closedByClient).toBe(true);
    expect(connection.sockets[0]?.sent).toEqual([]);
  });

  it("frees the slot when a tab leaves during dictation", async () => {
    const { connection, origin, ws } = await start("silent");
    const first = await browser(ws, origin);
    first.socket.send(JSON.stringify({ type: "start" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    first.socket.send(Buffer.alloc(8000));
    first.socket.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(connection.sockets[0]?.closedByClient).toBe(true);
    const second = await browser(ws, origin);
    second.socket.send(JSON.stringify({ type: "start" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(second.messages).toEqual([]);
    expect(connection.sockets).toHaveLength(2);
    second.socket.close();
  });

  it("ends the audio at the session limit", async () => {
    const { connection, origin, ws } = await start();
    const client = await browser(ws, origin);
    client.socket.send(JSON.stringify({ type: "start" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const done = client.next("done");
    for (let second = 0; second < maxSessionSeconds + 5; second += 1) {
      client.socket.send(Buffer.alloc(32000));
    }
    await done;
    expect(appended(connection.sockets[0]).reduce((sum, bytes) => sum + bytes, 0)).toBe(maxSessionSeconds * 32000);
    client.socket.close();
  });

  it("runs one session at a time across tabs and reports a failed session by its kind", async () => {
    const { origin, ws } = await start("errorEvent");
    const first = await browser(ws, origin);
    const second = await browser(ws, origin);
    const failed = first.next("error");
    const busy = second.next("error");
    first.socket.send(JSON.stringify({ type: "start" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    second.socket.send(JSON.stringify({ type: "start" }));
    await Promise.all([failed, busy]);
    expect(first.messages.at(-1)).toEqual({ type: "error", kind: "upstreamError" });
    expect(second.messages.at(-1)).toEqual({ type: "error", kind: "busy" });
    first.socket.close();
    second.socket.close();
  });
});
