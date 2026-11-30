import { request } from "node:http";
import { concatBytes, u32, utf8 } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { pad, seal } from "@usewisp/embed-protocol/channelSeal";
import { afterEach, describe, expect, it } from "vitest";
import { startHarness } from "../helpers/channelHarness.js";
import type { Harness } from "../helpers/channelHarness.js";
import { exchange, openChannel, postFrame, readReply, sealFrame } from "../helpers/fakeEnclave.js";
import type { TestChannel } from "../helpers/fakeEnclave.js";

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function refusal(response: Response): Promise<[number, unknown]> {
  return [response.status, ((await response.json()) as { error: unknown }).error];
}

async function sealedPlaintext(channel: TestChannel, counter: number, plaintext: Uint8Array<ArrayBuffer>): Promise<Bytes> {
  return concatBytes(u32(counter), await seal(channel.keys.clientToEnclave, counter, 0, plaintext));
}

function payload(head: string, body = ""): Uint8Array<ArrayBuffer> {
  const headBytes = utf8(head);
  return concatBytes(u32(headBytes.length), headBytes, utf8(body));
}

const echo = { method: "GET", path: "/echo/valid", headers: {} };

/*
 * Posts a frame through node:http and holds back its last byte until finish
 * is called, so that two copies reach the tunnel's window together.
 */
function heldUpload(channel: TestChannel, frame: Uint8Array): { finish: () => void; answer: Promise<{ status: number; body: string }> } {
  const outgoing = request(`${channel.url}/v1/c/${channel.channelID}`, { method: "POST", headers: { "content-length": String(frame.length) } });
  const answer = new Promise<{ status: number; body: string }>((resolve, reject) => {
    outgoing.on("response", (response) => {
      let body = "";
      response.on("data", (chunk) => (body += String(chunk)));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    outgoing.on("error", reject);
  });
  outgoing.write(frame.subarray(0, frame.length - 1));
  return { finish: () => outgoing.end(frame.subarray(frame.length - 1)), answer };
}

describe("the tunnel", () => {
  it("passes a sealed request with a binary body to the router and seals its answer", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const body = Uint8Array.from({ length: 300 }, (_, index) => index % 256);
    const reply = await exchange(channel, 0, { method: "POST", path: "/echo/upload?x=1&y=%20z", headers: { "content-type": "application/octet-stream", "x-test": "yes" } }, body);
    const echoed = JSON.parse(reply.text) as { method: string; path: string; headers: Record<string, string>; body: string };
    expect(reply.head.status).toBe(200);
    expect(reply.head.headers["content-type"]).toBe("application/json");
    expect([echoed.method, echoed.path, echoed.headers["x-test"], echoed.headers["content-length"]]).toEqual(["POST", "/echo/upload?x=1&y=%20z", "yes", "300"]);
    expect(Buffer.from(echoed.body, "utf8").equals(Buffer.from(new TextDecoder().decode(body), "utf8"))).toBe(true);
    expect(reply.fin).toBe(true);
    expect(reply.frames.filter((frame) => frame.fin)).toHaveLength(1);
  });

  it("executes two concurrent copies of one frame once", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const frame = await sealFrame(channel, 3, { method: "POST", path: "/echo/once", headers: {} }, utf8("pay"));
    const copies = [heldUpload(channel, frame), heldUpload(channel, frame)];
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (const copy of copies) {
      copy.finish();
    }
    const answers = await Promise.all(copies.map((copy) => copy.answer));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(answers.find((answer) => answer.status === 409)?.body).toBe('{"error":"counter_replayed"}');
    expect(answers.find((answer) => answer.status === 200)?.body).toMatch(/^data: /);
    expect(harness.controls.calls).toEqual([{ method: "POST", path: "/echo/once" }]);
  });

  it("answers counter_replayed to a frame sent again after its response ended", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const frame = await sealFrame(channel, 0, echo);
    await readReply(channel, 0, await postFrame(channel, frame));
    expect(await refusal(await postFrame(channel, frame))).toEqual([409, "counter_replayed"]);
    expect(harness.controls.calls).toHaveLength(1);
  });

  it("answers counter_too_old below the window and executes nothing", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    await exchange(channel, 2000, echo);
    expect(await refusal(await postFrame(channel, await sealFrame(channel, 975, echo)))).toEqual([409, "counter_too_old"]);
    await exchange(channel, 976, echo);
    expect(harness.controls.calls).toHaveLength(2);
  });

  it("answers bad_frame to frames that do not open and leaves their counter usable", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const tampered = await sealFrame(channel, 0, echo);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    const badPadding = new Uint8Array(256);
    badPadding.set(u32(253));
    const frames = [
      tampered,
      new Uint8Array(19),
      u32(0),
      new Uint8Array(0),
      await sealedPlaintext(channel, 0, badPadding),
      await sealedPlaintext(channel, 0, new Uint8Array(3)),
      await sealedPlaintext(channel, 0, pad(concatBytes(u32(100), utf8("{}")), 256)),
      await sealedPlaintext(channel, 0, pad(payload("not json"), 256)),
      await sealedPlaintext(channel, 0, pad(concatBytes(u32(2), Uint8Array.of(0xff, 0xfe)), 256)),
    ];
    for (const frame of frames) {
      expect(await refusal(await postFrame(channel, frame))).toEqual([400, "bad_frame"]);
    }
    expect(harness.controls.calls).toEqual([]);
    expect((await exchange(channel, 0, echo)).head.status).toBe(200);
  });

  it("answers bad_frame to a malformed inner method, path or headers without recording the counter", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const heads: unknown[] = [
      { method: "GE T", path: "/echo/x", headers: {} },
      { method: "", path: "/echo/x", headers: {} },
      { method: "CONNECT", path: "/echo/x", headers: {} },
      { method: "TRACE", path: "/echo/x", headers: {} },
      { method: 5, path: "/echo/x", headers: {} },
      { method: "GET", path: "echo/x", headers: {} },
      { method: "GET", path: "//evil.example/echo/x", headers: {} },
      { method: "GET", path: "http://evil.example/echo/x", headers: {} },
      { method: "GET", path: "/\\evil.example/echo/x", headers: {} },
      { method: "GET", path: "/echo/a b", headers: {} },
      { method: "GET", path: "/echo/x#fragment", headers: {} },
      { method: "GET", path: "/echo/%zz", headers: {} },
      { method: "GET", path: "/echo/é", headers: {} },
      { method: "GET", path: "", headers: {} },
      { method: "GET", path: "/echo/x", headers: { "X-Upper": "1" } },
      { method: "GET", path: "/echo/x", headers: { "bad name": "1" } },
      { method: "GET", path: "/echo/x", headers: { "": "1" } },
      { method: "GET", path: "/echo/x", headers: { "x-split": "a\r\nx-injected: 1" } },
      { method: "GET", path: "/echo/x", headers: { "x-split": "a\nb" } },
      { method: "GET", path: "/echo/x", headers: { "x-nul": "a\u0000b" } },
      { method: "GET", path: "/echo/x", headers: { "x-number": 1 } },
      { method: "GET", path: "/echo/x", headers: [] },
      { method: "GET", path: "/echo/x" },
      { method: "GET", path: "/echo/x", headers: {}, extra: true },
      [],
      "GET /echo/x",
    ];
    for (const head of heads) {
      const frame = await sealedPlaintext(channel, 0, pad(payload(JSON.stringify(head)), 256));
      expect([head, ...(await refusal(await postFrame(channel, frame)))]).toEqual([head, 400, "bad_frame"]);
    }
    expect(harness.controls.calls).toEqual([]);
    expect((await exchange(channel, 0, echo)).head.status).toBe(200);
  });

  it("answers bad_frame to a GET or HEAD with a body", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    for (const method of ["GET", "HEAD", "get"]) {
      const frame = await sealFrame(channel, 0, { method, path: "/echo/x", headers: {} }, utf8("body"));
      expect(await refusal(await postFrame(channel, frame))).toEqual([400, "bad_frame"]);
    }
    expect(harness.controls.calls).toEqual([]);
  });

  it("answers unknown_channel to an ID it never issued, without reading further", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const frame = await sealFrame(channel, 0, echo);
    for (const channelID of ["AAAAAAAAAAAAAAAAAAAAAA", channel.channelID.slice(1), `${channel.channelID}A`]) {
      expect(await refusal(await postFrame({ ...channel, channelID }, frame))).toEqual([404, "unknown_channel"]);
    }
    expect(harness.controls.calls).toEqual([]);
  });

  it("answers unknown_channel after a restart and never reaches the new router", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const frame = await sealFrame(channel, 0, { method: "POST", path: "/echo/recorded", headers: {} }, utf8("recorded"));
    await readReply(channel, 0, await postFrame(channel, frame));
    const restarted = await startHarness();
    try {
      expect(await refusal(await postFrame(channel, frame, { url: restarted.url }))).toEqual([404, "unknown_channel"]);
      expect(restarted.controls.calls).toEqual([]);
      expect(restarted.quotes.requested).toEqual([]);
    } finally {
      await restarted.close();
    }
  });

  it("executes requests sent out of order within the window", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    for (const counter of [5, 1, 3, 0]) {
      expect((await exchange(channel, counter, echo)).head.status).toBe(200);
    }
    expect(harness.controls.calls).toHaveLength(4);
  });
});
