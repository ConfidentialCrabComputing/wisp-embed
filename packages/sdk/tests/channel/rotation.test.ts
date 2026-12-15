import { describe, expect, it, vi } from "vitest";
import { randomBytes } from "@usewisp/embed-protocol/channelBytes";
import { refreshMs } from "@usewisp/embed-protocol/channelConstants";
import { refreshAheadMs } from "../../src/channel.js";
import { call, echoed, gate, setup, until } from "../helpers/channelHarness.js";
import { channelError, jsonResponse } from "../helpers/fakeEnclave.js";

describe("a channel one minute before REFRESH", () => {
  it("opens the next channel in the background while requests stay on the current one, then moves them to it", async () => {
    const { enclave, clock, channel } = setup();
    await echoed(await channel.request(call("GET", "/first")));
    clock.value += refreshMs - refreshAheadMs;
    const held = gate();
    let answered = false;
    enclave.handshakes.push(async (handshake) => {
      await held.opened;
      const answer = jsonResponse(await handshake.answer());
      answered = true;
      return answer;
    });
    await echoed(await channel.request(call("GET", "/during")));
    await echoed(await channel.request(call("GET", "/stillDuring")));
    expect(enclave.handshakeCount()).toBe(2);
    held.open();
    await until(() => answered);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await echoed(await channel.request(call("GET", "/after")));
    const channelOf = (path: string) => enclave.opened.find((request) => request.head.path === path)?.channelID;
    expect(channelOf("/during")).toBe(channelOf("/first"));
    expect(channelOf("/stillDuring")).toBe(channelOf("/first"));
    expect(channelOf("/after")).not.toBe(channelOf("/first"));
    expect(enclave.handshakeCount()).toBe(2);
  });

  it("tells a request it left only once it goes out on a usable channel", async () => {
    const { enclave, channel } = setup();
    let sent = 0;
    const held = gate();
    enclave.handshakes.push(async (handshake) => {
      await held.opened;
      return jsonResponse(await handshake.answer());
    });
    const answer = channel.request({ ...call("GET"), onSent: () => (sent += 1) });
    await until(() => enclave.handshakeCount() === 1);
    expect(sent).toBe(0);
    held.open();
    await echoed(await answer);
    expect(sent).toBe(1);
  });

  it("keeps the current channel when the background handshake fails, and does not try again before REFRESH", async () => {
    const { enclave, clock, channel } = setup();
    const start = clock.value;
    await echoed(await channel.request(call("GET")));
    clock.value = start + refreshMs - refreshAheadMs;
    enclave.handshakes.push(() => channelError("attestation_unavailable"));
    await echoed(await channel.request(call("GET")));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await echoed(await channel.request(call("GET")));
    expect(enclave.handshakeCount()).toBe(2);
    clock.value = start + refreshMs;
    await echoed(await channel.request(call("GET")));
    expect(enclave.handshakeCount()).toBe(3);
  });
});

describe("a channel REFRESH old by the wall clock", () => {
  it("is replaced by the next request, its age counted from the handshake request, with counters from 0 on each channel", async () => {
    const { enclave, clock, channel } = setup();
    const start = clock.value;
    enclave.handshakes.push(async (handshake) => {
      clock.value += 10_000;
      return jsonResponse(await handshake.answer());
    });
    await echoed(await channel.request(call("GET")));
    clock.value = start + refreshMs - refreshAheadMs - 1;
    await echoed(await channel.request(call("GET")));
    expect(enclave.handshakeCount()).toBe(1);
    clock.value = start + refreshMs;
    await echoed(await channel.request(call("GET")));
    await echoed(await channel.request(call("GET")));
    expect(enclave.handshakeCount()).toBe(2);
    expect(enclave.counters()).toEqual([0, 1, 0, 1]);
    expect(new Set(enclave.opened.slice(2).map((request) => request.channelID)).size).toBe(1);
    expect(enclave.opened[2]?.channelID).not.toBe(enclave.opened[0]?.channelID);
  });

  it("is never fallen back to while a new handshake cannot complete", async () => {
    const { enclave, clock, channel } = setup();
    await echoed(await channel.request(call("GET")));
    clock.value += refreshMs;
    enclave.handshakes.push(() => channelError("attestation_unavailable"), () => channelError("busy", { "retry-after": "5" }));
    expect(await channel.request(call("GET"))).toEqual({ failure: "channelFailed" });
    expect(await channel.request(call("GET"))).toEqual({ failure: "channelFailed", retryAt: clock.value + 5_000 });
    expect(await channel.request(call("GET"))).toEqual({ failure: "channelFailed", retryAt: clock.value + 5_000 });
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length]).toEqual([3, 1]);
  });

  it("is not used once the replacement fails verification, and the instance stops", async () => {
    const { enclave, clock, channel } = setup();
    await echoed(await channel.request(call("GET")));
    clock.value += refreshMs;
    enclave.handshakes.push(async (handshake) => jsonResponse(await handshake.answer({ nonce: randomBytes(32) })));
    expect(await channel.request(call("GET"))).toEqual({ failure: "attestationFailed" });
    clock.value -= refreshMs;
    expect(await channel.request(call("GET"))).toEqual({ failure: "attestationFailed" });
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length]).toEqual([2, 1]);
  });

  it("finishes a request sent before the rotation there, while new requests use the replacement", async () => {
    const { enclave, clock, channel } = setup();
    await echoed(await channel.request(call("GET")));
    const held = gate();
    enclave.tunnels.push(async (tunnel) => {
      await held.opened;
      return new Response((await tunnel.frames({ body: "old" })).join(""), { headers: { "content-type": "text/event-stream" } });
    });
    const before = channel.request(call("POST", "/before"));
    await until(() => enclave.opened.length === 2);
    clock.value += refreshMs;
    expect((await echoed(await channel.request(call("POST", "/after")))).path).toBe("/after");
    held.open();
    expect(await ((await before) as Response).text()).toBe("old");
    const channelOf = (path: string) => enclave.opened.find((request) => request.head.path === path)?.channelID;
    expect(channelOf("/before")).toBe(enclave.opened[0]?.channelID);
    expect(channelOf("/after")).not.toBe(channelOf("/before"));
    expect(enclave.handshakeCount()).toBe(2);
  });

  it("answered late with unknown_channel leaves the replacement current and resends there without a handshake", async () => {
    const { enclave, clock, channel } = setup();
    await echoed(await channel.request(call("GET")));
    const held = gate();
    enclave.tunnels.push(async () => {
      await held.opened;
      return channelError("unknown_channel");
    });
    const late = channel.request(call("GET", "/late"));
    await until(() => enclave.opened.length === 2);
    clock.value += refreshMs;
    await echoed(await channel.request(call("GET", "/fresh")));
    held.open();
    expect((await echoed(await late)).path).toBe("/late");
    await echoed(await channel.request(call("GET")));
    expect(enclave.handshakeCount()).toBe(2);
    expect(new Set(enclave.opened.slice(2).map((request) => request.channelID)).size).toBe(1);
  });
});

describe("a channel the token keeper moved past", () => {
  it("is never used once a newer generation arrived, even while the request was being sealed: it is sealed again on a fresh channel", async () => {
    let renewed = 0;
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (...args) => {
      const sealed = await encrypt(...args);
      renewed = 1;
      return sealed;
    });
    const { enclave, channel } = setup({ generation: () => renewed });
    expect((await echoed(await channel.request(call("POST")))).method).toBe("POST");
    spy.mockRestore();
    const used = enclave.opened.map((opened) => opened.channelID);
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length, used.length]).toEqual([2, 1, 1]);
    expect(enclave.channels.has(used[0] ?? "")).toBe(true);
  });
});
