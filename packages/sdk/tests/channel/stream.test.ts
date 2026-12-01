import { describe, expect, it } from "vitest";
import { concatBytes, u32, utf8 } from "@usewisp/embed-protocol/channelBytes";
import { maxDataLineCharacters, maxEventPlaintext } from "@usewisp/embed-protocol/channelConstants";
import { encodeResponsePayload } from "@usewisp/embed-protocol/channelFrames";
import { StreamBroken } from "../../src/channelFailure.js";
import { call, setup, until } from "../helpers/channelHarness.js";
import { eventStream, pushStream } from "../helpers/fakeEnclave.js";
import type { TunnelCall, TunnelScript } from "../helpers/fakeEnclave.js";

const streamBroken = { failure: "streamBroken" };
const sseHead = { status: 200, headers: { "content-type": "text/event-stream" } };

function largeBody(length: number): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) {
    body[index] = (index * 31 + (index >> 8)) & 255;
  }
  return body;
}

function lines(build: (tunnel: TunnelCall) => Promise<string[]>): TunnelScript {
  return async (tunnel) => eventStream((await build(tunnel)).join(""));
}

async function brokenWith(script: TunnelScript): Promise<void> {
  const { enclave, channel } = setup();
  enclave.tunnels.push(script);
  expect(await channel.request(call("GET"))).toEqual(streamBroken);
}

describe("a response that is not an event stream", () => {
  it("is reassembled exactly from several frames, the first a data line of exactly the maximum length", async () => {
    const { enclave, channel } = setup();
    const body = largeBody(2 * maxEventPlaintext + 1000);
    const sent: string[] = [];
    enclave.tunnels.push(
      lines(async (tunnel) => {
        sent.push(...(await tunnel.frames({ body, headers: { "content-type": "application/octet-stream", "x-inner": "1" } })));
        return sent;
      }),
    );
    const answer = (await channel.request(call("GET"))) as Response;
    expect(sent.map((line) => line.length - "data: \n\n".length)).toEqual([maxDataLineCharacters, maxDataLineCharacters, expect.any(Number)]);
    expect([answer.status, answer.headers.get("x-inner")]).toEqual([200, "1"]);
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(body);
  });

  it("is withheld when its final frame is missing", async () => {
    await brokenWith(lines(async (tunnel) => (await tunnel.frames({ body: largeBody(maxEventPlaintext + 10) })).slice(0, 1)));
    await brokenWith(lines(async (tunnel) => (await tunnel.frames({ body: "abcdef" }, 2)).slice(0, 2)));
  });

  it("keeps its status and a null body for 204", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(lines((tunnel) => tunnel.frames({ status: 204, headers: {} })));
    const answer = (await channel.request(call("DELETE"))) as Response;
    expect([answer.status, answer.body]).toEqual([204, null]);
  });
});

describe("an inner event stream", () => {
  it("is handed over when frame 0 opens and errors with StreamBroken on a break, keeping what was delivered", async () => {
    const { enclave, channel } = setup();
    const stream = pushStream();
    enclave.tunnels.push(async (tunnel) => {
      stream.push(await tunnel.event(0, encodeResponsePayload(false, sseHead, utf8("data: a\n\n"))));
      return eventStream(stream.stream);
    });
    const answer = (await channel.request(call("POST", "/v1/turns"))) as Response;
    expect(answer.headers.get("content-type")).toBe("text/event-stream");
    const reader = answer.body?.getReader();
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("data: a\n\n");
    stream.push("event: nope\n");
    const failure = await reader?.read().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StreamBroken);
    expect((failure as StreamBroken).failure).toBe("streamBroken");
  });

  it("streams frames as they open and ends at FIN", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(
      lines(async (tunnel) => [
        await tunnel.event(0, encodeResponsePayload(false, sseHead, utf8(""))),
        await tunnel.event(1, encodeResponsePayload(false, undefined, utf8("data: 1\n\n"))),
        ":\n\n",
        await tunnel.event(2, encodeResponsePayload(true, undefined, utf8("data: 2\n\n"))),
      ]),
    );
    expect(await ((await channel.request(call("POST"))) as Response).text()).toBe("data: 1\n\ndata: 2\n\n");
  });

  it("reads no further outer frame while its reader does not ask, and delivers every frame once it reads", async () => {
    const { enclave, channel } = setup();
    let pulled = 0;
    enclave.tunnels.push(async (tunnel) => {
      const frames = [await tunnel.event(0, encodeResponsePayload(false, sseHead, utf8("data: 0\n\n")))];
      for (let seq = 1; seq < 20; seq += 1) {
        frames.push(await tunnel.event(seq, encodeResponsePayload(seq === 19, undefined, utf8(`data: ${seq}\n\n`))));
      }
      const outer = new ReadableStream<Uint8Array>(
        {
          pull: (controller) => {
            const next = frames[pulled];
            pulled += 1;
            if (next === undefined) {
              controller.close();
              return;
            }
            controller.enqueue(utf8(next));
          },
        },
        { highWaterMark: 0 },
      );
      return eventStream(outer);
    });
    const answer = (await channel.request(call("POST", "/v1/turns"))) as Response;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pulled).toBeLessThan(4);
    const expected = Array.from({ length: 20 }, (_unused, seq) => `data: ${seq}\n\n`).join("");
    expect(await answer.text()).toBe(expected);
    expect(pulled).toBeGreaterThanOrEqual(20);
  });

  it("errors with StreamBroken when the outer stream ends before FIN", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(lines(async (tunnel) => [await tunnel.event(0, encodeResponsePayload(false, sseHead, utf8("data: a\n\n")))]));
    const answer = (await channel.request(call("POST"))) as Response;
    await expect(answer.text()).rejects.toBeInstanceOf(StreamBroken);
  });
});

describe("streamBroken", () => {
  it.each([
    ["an event field", "event: x\n"],
    ["an id field", "id: 1\n"],
    ["a data line without its space", "data:AAAA\n\n"],
    ["two data lines in one event", "data: AAAA\ndata: AAAA\n\n"],
    ["a carriage return", "data: AAAA\r\n\r\n"],
    ["a value that is not base64url", "data: AA+/\n\n"],
  ])("comes from %s", async (_name, text) => {
    await brokenWith(lines(async (tunnel) => [text, ...(await tunnel.frames({ body: "x" }))]));
  });

  it.each([
    ["a pad_len past the plaintext", (tunnel: TunnelCall) => tunnel.sealed(0, concatBytes(u32(61), new Uint8Array(60)))],
    ["a pad_len of 0xFFFFFFFF", (tunnel: TunnelCall) => tunnel.sealed(0, concatBytes(u32(0xffffffff), new Uint8Array(60)))],
    ["a plaintext shorter than 4 bytes", (tunnel: TunnelCall) => tunnel.sealed(0, Uint8Array.of(0, 0, 0))],
    ["an unknown flag", (tunnel: TunnelCall) => tunnel.event(0, concatBytes(Uint8Array.of(0x02), encodeResponsePayload(true, sseHead, utf8("")).slice(1)))],
    ["FIN with another bit", (tunnel: TunnelCall) => tunnel.event(0, concatBytes(Uint8Array.of(0x81), encodeResponsePayload(true, sseHead, utf8("")).slice(1)))],
    ["a head that is not JSON", (tunnel: TunnelCall) => tunnel.event(0, concatBytes(Uint8Array.of(1), u32(3), utf8("{x}")))],
    ["a head longer than the payload", (tunnel: TunnelCall) => tunnel.event(0, concatBytes(Uint8Array.of(1), u32(90), utf8("{}")))],
  ])("comes from a frame with %s", async (_name, frame) => {
    await brokenWith(async (tunnel) => eventStream(await frame(tunnel)));
  });

  it.each([
    ["no headers", { status: 200 }],
    ["an extra field", { ...sseHead, statusText: "OK" }],
    ["a status below 200", { status: 101, headers: {} }],
    ["a status above 599", { status: 600, headers: {} }],
    ["a fractional status", { status: 200.5, headers: {} }],
    ["a status as text", { status: "200", headers: {} }],
    ["a header that is not text", { status: 200, headers: { "x-n": 1 } }],
    ["headers as a list", { status: 200, headers: [] }],
    ["an invalid header name", { status: 200, headers: { "bad name": "x" } }],
  ])("comes from a head with %s", async (_name, head) => {
    const json = utf8(JSON.stringify(head));
    await brokenWith(async (tunnel) => eventStream(await tunnel.event(0, concatBytes(Uint8Array.of(1), u32(json.length), json))));
  });

  it.each([
    ["out of order", [1, 0, 2]],
    ["repeated", [0, 0, 1, 2]],
    ["lost", [0, 2]],
  ])("comes from frames %s", async (_name, order) => {
    await brokenWith(
      lines(async (tunnel) => {
        const frames = await tunnel.frames({ body: "abcdef" }, 2);
        return order.map((index) => frames[index] ?? "");
      }),
    );
  });

  it("comes from a stream that ends mid-line or fails", async () => {
    await brokenWith(lines(async (tunnel) => [(await tunnel.frames({ body: "x" }))[0]?.slice(0, -1) ?? ""]));
    await brokenWith(() => eventStream(new ReadableStream({ pull: (controller) => controller.error(new TypeError("reset")) })));
  });

  it("comes from a data line one character over the limit", async () => {
    await brokenWith(() => eventStream(`data: ${"A".repeat(maxDataLineCharacters + 1)}\n\n`));
    await brokenWith(() => eventStream(`:${"A".repeat(maxDataLineCharacters + 6)}\n\n`));
  });

  it("comes at once from an unfinished line one character over the limit, while one at the limit is read on", async () => {
    const over = setup();
    const overStream = pushStream();
    over.enclave.tunnels.push(() => eventStream(overStream.stream));
    const refused = over.channel.request(call("GET"));
    await until(() => overStream.stream.locked);
    overStream.push(`data: ${"A".repeat(maxDataLineCharacters)}`);
    overStream.push("A");
    expect(await refused).toEqual(streamBroken);
    expect(overStream.state.cancelled).toBe(true);

    const { enclave, channel } = setup();
    const stream = pushStream();
    let rest = "";
    enclave.tunnels.push(async (tunnel) => {
      const [first = "", ...others] = await tunnel.frames({ body: largeBody(maxEventPlaintext) });
      stream.push(first.slice(0, -2));
      rest = `\n\n${others.join("")}`;
      return eventStream(stream.stream);
    });
    let settled = false;
    const accepted = channel.request(call("GET")).finally(() => {
      settled = true;
    });
    await until(() => stream.stream.locked && rest !== "");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    stream.push(rest);
    expect(new Uint8Array(await ((await accepted) as Response).arrayBuffer())).toEqual(largeBody(maxEventPlaintext));
  });
});
