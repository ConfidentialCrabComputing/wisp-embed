import { describe, expect, it } from "vitest";
import { utf8 } from "@usewisp/embed-protocol/channelBytes";
import { encodeResponsePayload } from "@usewisp/embed-protocol/channelFrames";
import { call, echoed, gate, setup, until } from "../helpers/channelHarness.js";
import { channelError, eventStream, jsonResponse, pushStream } from "../helpers/fakeEnclave.js";
import type { TunnelCall, TunnelScript } from "../helpers/fakeEnclave.js";

const rejections = ["counter_too_old", "unknown_channel", "bad_frame"] as const;

function channelsUsed(opened: { channelID: string }[]): number {
  return new Set(opened.map((request) => request.channelID)).size;
}

describe("a request that is not idempotent", () => {
  it.each(rejections)("ends as requestRejected on %s, without resend", async (code) => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => channelError(code));
    expect(await channel.request(call("POST"))).toEqual({ failure: "requestRejected" });
    expect([enclave.tunnelRequests().length, enclave.handshakeCount()]).toEqual([1, 1]);
  });

  it.each(["unknown_channel", "bad_frame"] as const)("after %s makes no handshake, and the caller's next request makes one", async (code) => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => channelError(code));
    expect(await channel.request(call("PATCH"))).toEqual({ failure: "requestRejected" });
    expect(enclave.handshakeCount()).toBe(1);
    await echoed(await channel.request(call("POST")));
    expect([enclave.handshakeCount(), channelsUsed(enclave.opened)]).toEqual([2, 2]);
  });

  it("after counter_too_old keeps the channel", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => channelError("counter_too_old"));
    expect(await channel.request(call("POST"))).toEqual({ failure: "requestRejected" });
    await echoed(await channel.request(call("POST")));
    expect([enclave.handshakeCount(), ...enclave.counters()]).toEqual([1, 0, 1]);
  });
});

describe("an idempotent request", () => {
  it.each(["GET", "HEAD", "PUT", "DELETE", "get"])("%s is resent on a new channel after unknown_channel from an enclave that restarted", async (method) => {
    const { enclave, channel } = setup();
    await echoed(await channel.request(call("GET")));
    enclave.channels.clear();
    const answer = await channel.request(call(method));
    expect(answer).toBeInstanceOf(Response);
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length, channelsUsed(enclave.opened)]).toEqual([2, 3, 2]);
  });

  it("is resent on a new channel after bad_frame", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => channelError("bad_frame"));
    expect((await echoed(await channel.request(call("DELETE", "/v1/items/1")))).method).toBe("DELETE");
    expect([enclave.handshakeCount(), channelsUsed(enclave.opened)]).toEqual([2, 2]);
  });

  it("is sealed again under a fresh counter on the same channel after counter_too_old", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => channelError("counter_too_old"));
    await echoed(await channel.request(call("PUT")));
    expect([enclave.handshakeCount(), ...enclave.counters()]).toEqual([1, 0, 1]);
  });

  it.each([
    ["repeated", ["unknown_channel", "unknown_channel", "unknown_channel"]],
    ["mixed", ["counter_too_old", "bad_frame", "unknown_channel"]],
  ] as const)("is sent exactly three times on %s rejections, then fails as channelFailed", async (_name, codes) => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(...codes.map((code): TunnelScript => () => channelError(code)));
    expect(await channel.request(call("GET"))).toEqual({ failure: "channelFailed" });
    expect(enclave.tunnelRequests()).toHaveLength(3);
    await echoed(await channel.request(call("GET")));
  });

  it("succeeds on its third send", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => channelError("bad_frame"), () => channelError("counter_too_old"));
    await echoed(await channel.request(call("GET")));
    expect(enclave.tunnelRequests()).toHaveLength(3);
  });

  it("ends as channelFailed when the handshake its resend needs does not complete", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => channelError("unknown_channel"));
    enclave.handshakes.push((handshake) => handshake.answer().then(jsonResponse), () => channelError("attestation_unavailable"));
    expect(await channel.request(call("GET"))).toEqual({ failure: "channelFailed" });
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length]).toEqual([2, 1]);
  });
});

describe("a discarded channel", () => {
  it("lets a response in flight finish after a sibling request gets bad_frame", async () => {
    const { enclave, channel } = setup();
    const stream = pushStream();
    let turn: TunnelCall | undefined;
    enclave.tunnels.push(async (tunnel) => {
      turn = tunnel;
      stream.push(await tunnel.event(0, encodeResponsePayload(false, { status: 200, headers: { "content-type": "text/event-stream" } }, utf8("data: one\n\n"))));
      return eventStream(stream.stream);
    });
    const running = await channel.request(call("POST", "/v1/turns"));
    enclave.tunnels.push(() => channelError("bad_frame"));
    expect(await channel.request(call("POST"))).toEqual({ failure: "requestRejected" });
    stream.push((await turn?.event(1, encodeResponsePayload(true, undefined, utf8("data: two\n\n")))) ?? "");
    expect(await (running as Response).text()).toBe("data: one\n\ndata: two\n\n");
    await echoed(await channel.request(call("GET")));
    expect([enclave.handshakeCount(), channelsUsed(enclave.opened)]).toEqual([2, 2]);
  });

  it.each(["unknown_channel", "counter_too_old"] as const)("answered late with %s leaves the new channel current and resends there without a handshake", async (code) => {
    const { enclave, channel } = setup();
    await echoed(await channel.request(call("GET")));
    const held = gate();
    enclave.tunnels.push(async () => {
      await held.opened;
      return channelError(code);
    });
    const late = channel.request(call("GET", "/late"));
    await until(() => enclave.opened.length === 2);
    enclave.tunnels.push(() => channelError("bad_frame"));
    expect(await channel.request(call("POST"))).toEqual({ failure: "requestRejected" });
    await echoed(await channel.request(call("GET", "/fresh")));
    expect(enclave.handshakeCount()).toBe(2);
    held.open();
    expect((await echoed(await late)).path).toBe("/late");
    await echoed(await channel.request(call("GET")));
    expect([enclave.handshakeCount(), channelsUsed(enclave.opened)]).toEqual([2, 2]);
    const channelOf = (path: string) => enclave.opened.filter((request) => request.head.path === path).map((request) => request.channelID);
    expect(channelOf("/late")).toEqual([enclave.opened[0]?.channelID, ...channelOf("/fresh")]);
  });
});

describe("answers that are not resent", () => {
  it("refuses a request larger than the channel carries without sending it", async () => {
    const { enclave, channel } = setup();
    expect(await channel.request(call("POST", "/v1/items", { body: new Uint8Array(2 ** 25) }))).toEqual({ failure: "tooLarge" });
    expect(enclave.tunnelRequests()).toHaveLength(0);
  });

  it("counter_replayed is responseLost, too_large is tooLarge", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => channelError("counter_replayed"), () => channelError("too_large"));
    expect(await channel.request(call("GET"))).toEqual({ failure: "responseLost" });
    expect(await channel.request(call("PUT"))).toEqual({ failure: "tooLarge" });
    expect(enclave.tunnelRequests()).toHaveLength(2);
  });

  it.each([
    ["unknown_channel under another status", () => jsonResponse({ error: "unknown_channel" }, 400)],
    ["bad_frame under 404", () => jsonResponse({ error: "bad_frame" }, 404)],
    ["counter_too_old under 400", () => jsonResponse({ error: "counter_too_old" }, 400)],
    ["a handshake code", () => channelError("bad_handshake")],
    ["an unknown code", () => jsonResponse({ error: "weird" }, 409)],
    ["an error with extra fields", () => jsonResponse({ error: "bad_frame", detail: "x" }, 400)],
    ["a gateway's 502 page", () => new Response("<html>Bad Gateway</html>", { status: 502, headers: { "content-type": "text/html" } })],
    ["a gateway's 403 page", () => new Response("Forbidden", { status: 403 })],
    ["a lost connection", () => Promise.reject(new TypeError("network error"))],
    ["an error body that breaks", () => new Response(new ReadableStream({ pull: (controller) => controller.error(new TypeError("reset")) }), { status: 404 })],
  ])("%s is responseLost", async (_name, script) => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(script);
    expect(await channel.request(call("GET"))).toEqual({ failure: "responseLost" });
    expect(enclave.tunnelRequests()).toHaveLength(1);
  });

  it("a 200 that is not an event stream is streamBroken", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => new Response("<html>Wi-Fi sign in</html>", { headers: { "content-type": "text/html" } }));
    expect(await channel.request(call("GET"))).toEqual({ failure: "streamBroken" });
    expect(enclave.tunnelRequests()).toHaveLength(1);
  });

  it("a stream that breaks after its first frame opened is streamBroken", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(async (tunnel) => eventStream((await tunnel.frames({ body: "x".repeat(100) }, 10)).slice(0, 3).join("")));
    expect(await channel.request(call("GET"))).toEqual({ failure: "streamBroken" });
    expect(enclave.tunnelRequests()).toHaveLength(1);
  });
});
