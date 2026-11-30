import { describe, expect, it, vi } from "vitest";
import { utf8 } from "@usewisp/embed-protocol/channelBytes";
import { encodeResponsePayload } from "@usewisp/embed-protocol/channelFrames";
import type { ChannelFailure } from "../../src/channelFailure.js";
import { StreamBroken } from "../../src/channelFailure.js";
import { call, channelFor, fakeTimers, setup, until } from "../helpers/channelHarness.js";
import { eventStream, fakeEnclave, hang, pushStream } from "../helpers/fakeEnclave.js";
import type { TunnelCall } from "../helpers/fakeEnclave.js";

const sseHead = { status: 200, headers: { "content-type": "text/event-stream" } };

function tracked(answer: Promise<Response | ChannelFailure>) {
  const state: { settled: boolean; answer?: Response | ChannelFailure } = { settled: false };
  void answer.then((value) => {
    state.settled = true;
    state.answer = value;
  });
  return state;
}

function silentTunnel() {
  const harness = setup();
  const stream = pushStream();
  const calls: TunnelCall[] = [];
  harness.enclave.tunnels.push((tunnel) => {
    calls.push(tunnel);
    return eventStream(stream.stream);
  });
  return { ...harness, stream, calls };
}

describe("IDLE_MAX", () => {
  it("aborts a response on which no byte arrived for 45 seconds after its headers, as streamBroken", async () => {
    fakeTimers();
    const { channel, stream } = silentTunnel();
    const answer = channel.request(call("GET"));
    const state = tracked(answer);
    await until(() => stream.stream.locked);
    await vi.advanceTimersByTimeAsync(44_900);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(await answer).toEqual({ failure: "streamBroken" });
    expect(stream.state.cancelled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends a channel error on which no byte arrived for IDLE_MAX, empty chunks included, as responseLost", async () => {
    fakeTimers();
    const { enclave, channel } = setup();
    const stream = pushStream();
    enclave.tunnels.push(() => new Response(stream.stream, { status: 409, headers: { "content-type": "application/json" } }));
    const answer = channel.request(call("POST"));
    const state = tracked(answer);
    await until(() => stream.stream.locked);
    stream.push('{"error":');
    for (let beat = 0; beat < 9; beat += 1) {
      stream.push("");
      await vi.advanceTimersByTimeAsync(4_900);
    }
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await answer).toEqual({ failure: "responseLost" });
    expect(stream.state.cancelled).toBe(true);
  });

  it("ends a channel error longer than any the service sends as responseLost, without waiting for its end", async () => {
    const { enclave, channel } = setup();
    const stream = pushStream();
    enclave.tunnels.push(() => new Response(stream.stream, { status: 404, headers: { "content-type": "application/json" } }));
    const answer = channel.request(call("POST"));
    await until(() => stream.stream.locked);
    stream.push(`{"error":"unknown_channel","padding":"${"x".repeat(2_000)}"}`);
    expect(await answer).toEqual({ failure: "responseLost" });
    expect(stream.state.cancelled).toBe(true);
  });

  it("is kept off by comment lines and partial lines, which count as bytes", async () => {
    fakeTimers();
    const { channel, stream, calls } = silentTunnel();
    const answer = channel.request(call("GET"));
    const state = tracked(answer);
    await until(() => stream.stream.locked);
    for (let beat = 0; beat < 8; beat += 1) {
      stream.push(":\n\n");
      await vi.advanceTimersByTimeAsync(40_000);
    }
    const [frame = ""] = (await calls[0]?.frames({ body: "kept" })) ?? [];
    stream.push(frame.slice(0, 10));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(state.settled).toBe(false);
    stream.push(frame.slice(10));
    expect(await ((await answer) as Response).text()).toBe("kept");
  });

  it("errors an inner event stream already handed over", async () => {
    fakeTimers();
    const { channel, stream, calls } = silentTunnel();
    const answer = channel.request(call("POST"));
    await until(() => calls.length === 1);
    stream.push(await (calls[0] as TunnelCall).event(0, encodeResponsePayload(false, sseHead, utf8("data: a\n\n"))));
    const body = ((await answer) as Response).text();
    const outcome = body.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(await outcome).toBeInstanceOf(StreamBroken);
  });
});

describe("the caller's signal", () => {
  it("cancels the outer request while it waits for headers", async () => {
    const { enclave, channel } = setup();
    const signals: AbortSignal[] = [];
    enclave.tunnels.push((tunnel) => {
      signals.push(tunnel.signal);
      return hang(tunnel.signal);
    });
    const caller = new AbortController();
    const answer = channel.request(call("GET", "/x", { signal: caller.signal }));
    await until(() => signals.length === 1);
    caller.abort(new DOMException("stopped", "AbortError"));
    await expect(answer).rejects.toMatchObject({ name: "AbortError", message: "stopped" });
    expect(signals[0]?.aborted).toBe(true);
    expect(enclave.tunnelRequests()).toHaveLength(1);
  });

  it("cancels the outer stream before and after the response is handed over", async () => {
    const before = silentTunnel();
    const caller = new AbortController();
    const waiting = before.channel.request(call("GET", "/x", { signal: caller.signal }));
    await until(() => before.stream.stream.locked);
    caller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    expect(before.stream.state.cancelled).toBe(true);

    const after = silentTunnel();
    const turn = new AbortController();
    const answer = after.channel.request(call("POST", "/v1/turns", { signal: turn.signal }));
    await until(() => after.calls.length === 1);
    after.stream.push(await (after.calls[0] as TunnelCall).event(0, encodeResponsePayload(false, sseHead, utf8("data: a\n\n"))));
    const body = ((await answer) as Response).text();
    turn.abort();
    await expect(body).rejects.toMatchObject({ name: "AbortError" });
    expect(after.stream.state.cancelled).toBe(true);
  });

  it("aborting as the headers arrive ends the request with its reason", async () => {
    const enclave = fakeEnclave();
    const caller = new AbortController();
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await enclave.fetch(input, init);
      if (String(input).includes("/v1/c/")) {
        caller.abort();
      }
      return response;
    };
    const channel = channelFor(enclave, { fetch });
    await expect(channel.request(call("GET", "/x", { signal: caller.signal }))).rejects.toMatchObject({ name: "AbortError" });
  });

  it("is refused at once when already aborted, with nothing sent", async () => {
    const { enclave, channel } = setup();
    await expect(channel.request(call("GET", "/x", { signal: AbortSignal.abort() }))).rejects.toMatchObject({ name: "AbortError" });
    expect(enclave.requests).toHaveLength(0);
  });
});

describe("ending a response early", () => {
  it("close() errors a body in flight and cancels its outer stream", async () => {
    const { channel, stream, calls } = silentTunnel();
    const answer = channel.request(call("POST"));
    await until(() => calls.length === 1);
    stream.push(await (calls[0] as TunnelCall).event(0, encodeResponsePayload(false, sseHead, utf8("data: a\n\n"))));
    const body = ((await answer) as Response).text();
    channel.close();
    await expect(body).rejects.toMatchObject({ name: "AbortError" });
    expect(stream.state.cancelled).toBe(true);
  });

  it("cancelling the inner body cancels the outer stream", async () => {
    const { channel, stream, calls } = silentTunnel();
    const answer = channel.request(call("POST"));
    await until(() => calls.length === 1);
    stream.push(await (calls[0] as TunnelCall).event(0, encodeResponsePayload(false, sseHead, utf8("data: a\n\n"))));
    await ((await answer) as Response).body?.cancel();
    await until(() => stream.state.cancelled);
  });
});
