import { request } from "node:http";
import type { IncomingMessage } from "node:http";
import { lifetimeMs, maxTunnelBody } from "@usewisp/embed-protocol/channelConstants";
import { afterEach, describe, expect, it } from "vitest";
import { startHarness, until } from "../helpers/channelHarness.js";
import type { Harness } from "../helpers/channelHarness.js";
import { exchange, openChannel, postFrame, readReply, sealFrame } from "../helpers/fakeEnclave.js";
import type { TestChannel } from "../helpers/fakeEnclave.js";

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const exposed = { "access-control-allow-origin": "*", "access-control-expose-headers": "Retry-After", "cache-control": "no-store" };
const blocked = { method: "GET", path: "/blocked", headers: {} };
const echo = { method: "GET", path: "/echo/x", headers: {} };

interface RawAnswer {
  status: number;
  headers: Record<string, unknown>;
  body: string;
  sent: number;
}

async function readAll(response: IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of response) {
    text += String(chunk);
  }
  return text;
}

/*
 * Uploads through node:http so the declared length and the chunking are the
 * test's: the body is written in 1 MiB chunks until the answer arrives or
 * the total is written, and the answer is read as soon as it comes.
 */
function upload(channel: TestChannel, headers: Record<string, string>, total: number): Promise<RawAnswer> {
  return new Promise((resolve, reject) => {
    let sent = 0;
    let answered = false;
    const outgoing = request(`${channel.url}/v1/c/${channel.channelID}`, { method: "POST", headers }, (response) => {
      answered = true;
      void readAll(response).then((body) => {
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body, sent });
        outgoing.destroy();
      }, reject);
    });
    outgoing.on("error", (error) => {
      if (!answered) {
        reject(error);
      }
    });
    const chunk = new Uint8Array(1024 * 1024);
    const write = () => {
      while (!answered && sent < total) {
        sent += chunk.length;
        if (!outgoing.write(chunk)) {
          outgoing.once("drain", write);
          return;
        }
      }
      if (!answered) {
        outgoing.end();
      }
    };
    write();
  });
}

describe("the tunnel's limits", () => {
  it("answers too_large at once to a declared Content-Length over the limit", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const answer = await upload(channel, { "content-length": String(maxTunnelBody + 1) }, maxTunnelBody + 1);
    expect([answer.status, answer.body]).toEqual([413, '{"error":"too_large"}']);
    expect(answer.headers).toMatchObject(exposed);
    expect(answer.sent).toBeLessThan(maxTunnelBody);
    expect(harness.controls.calls).toEqual([]);
  });

  it("answers too_large to a chunked upload that never ends, without waiting for its end", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const answer = await upload(channel, { "transfer-encoding": "chunked" }, 2 ** 40);
    expect([answer.status, answer.body]).toEqual([413, '{"error":"too_large"}']);
    expect(answer.sent).toBeLessThan(maxTunnelBody * 4);
    expect(harness.controls.calls).toEqual([]);
  });

  it("reads a body of exactly the limit and judges the frame", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const response = await postFrame(channel, new Uint8Array(maxTunnelBody));
    expect([response.status, await response.text()]).toEqual([400, '{"error":"bad_frame"}']);
  });

  it("answers busy with Retry-After when the open responses are at their cap, and records no counter", async () => {
    harness = await startHarness({ limits: { maxOpenResponses: 1 } });
    const channel = await openChannel(harness.url);
    const held = exchange(channel, 0, blocked);
    await until(() => harness?.controls.calls.length === 1);
    const frame = await sealFrame(channel, 1, echo);
    const busy = await postFrame(channel, frame);
    expect([busy.status, busy.headers.get("retry-after"), await busy.text()]).toEqual([429, "1", '{"error":"busy"}']);
    expect(busy.headers.get("access-control-expose-headers")).toBe("Retry-After");
    harness.controls.blocked.open();
    expect((await held).text).toBe("released");
    expect((await readReply(channel, 1, await postFrame(channel, frame))).head.status).toBe(200);
    expect(harness.controls.calls).toHaveLength(2);
  });

  it("lets a response in flight past LIFETIME finish while new requests get unknown_channel", async () => {
    harness = await startHarness({ limits: { maxChannels: 1 } });
    const channel = await openChannel(harness.url);
    const held = exchange(channel, 0, blocked);
    await until(() => harness?.controls.calls.length === 1);
    harness.clock.now = lifetimeMs + 1;
    const late = await postFrame(channel, await sealFrame(channel, 1, echo));
    expect([late.status, await late.text()]).toEqual([404, '{"error":"unknown_channel"}']);
    harness.controls.blocked.open();
    const finished = await held;
    expect([finished.text, finished.fin]).toEqual(["released", true]);
    expect(harness.controls.calls).toHaveLength(1);
    await openChannel(harness.url);
  });

  it("keeps an expired channel's keys counted until its last response ends", async () => {
    harness = await startHarness({ limits: { maxChannels: 1 } });
    const channel = await openChannel(harness.url);
    const held = exchange(channel, 0, blocked);
    await until(() => harness?.controls.calls.length === 1);
    harness.clock.now = lifetimeMs + 1;
    await expect(openChannel(harness.url)).rejects.toThrow("The handshake answered 429");
    harness.controls.blocked.open();
    await held;
    await openChannel(harness.url);
  });

  it("refuses a request whose channel expired while its body was arriving, before the router", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const frame = await sealFrame(channel, 0, echo);
    const clock = harness.clock;
    const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const outgoing = request(`${channel.url}/v1/c/${channel.channelID}`, { method: "POST", headers: { "content-length": String(frame.length) } }, (response) => {
        void readAll(response).then((body) => resolve({ status: response.statusCode ?? 0, body }), reject);
      });
      outgoing.write(frame.subarray(0, 10));
      setTimeout(() => {
        clock.now = lifetimeMs + 1;
        outgoing.end(frame.subarray(10));
      }, 50);
    });
    expect(answer).toEqual({ status: 404, body: '{"error":"unknown_channel"}' });
    expect(harness.controls.calls).toEqual([]);
  });
});
