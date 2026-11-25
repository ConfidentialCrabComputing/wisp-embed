import { describe, expect, it, vi } from "vitest";
import { call, echoed, fakeTimers, setup } from "../helpers/channelHarness.js";
import { channelError, jsonResponse } from "../helpers/fakeEnclave.js";

const unreadable = [["a date", "Wed, 21 Oct 2026 07:28:00 GMT"], ["a fraction", "1.5"], ["a sign", "+5"], ["a negative", "-1"], ["an empty value", ""], ["no header", undefined]] as const;

function retryAfter(value: string | undefined): Record<string, string> {
  if (value === undefined) {
    return {};
  }
  return { "retry-after": value };
}

describe("a handshake answered busy", () => {
  it("fails as channelFailed with an absolute retry time that requests made before it report unmoved, with no handshake", async () => {
    const { enclave, clock, channel } = setup();
    const start = clock.value;
    enclave.handshakes.push(() => {
      clock.value += 2_000;
      return channelError("busy", { "retry-after": "30" });
    });
    const retryAt = start + 32_000;
    expect(await channel.request(call("GET"))).toEqual({ failure: "channelFailed", retryAt });
    clock.value += 10_000;
    expect(await channel.request(call("POST"))).toEqual({ failure: "channelFailed", retryAt });
    clock.value = retryAt - 1;
    expect(await channel.request(call("GET"))).toEqual({ failure: "channelFailed", retryAt });
    expect(enclave.handshakeCount()).toBe(1);
    clock.value = retryAt;
    await echoed(await channel.request(call("GET")));
    expect(enclave.handshakeCount()).toBe(2);
  });

  it("caps Retry-After: 3600 at exactly 60 seconds after the answer arrived", async () => {
    const { enclave, clock, channel } = setup();
    enclave.handshakes.push(() => {
      clock.value += 5_000;
      return channelError("busy", { "retry-after": "3600" });
    });
    const arrival = clock.value + 5_000;
    expect(await channel.request(call("GET"))).toEqual({ failure: "channelFailed", retryAt: arrival + 60_000 });
  });

  it.each(unreadable)("gives no retry time for %s, so the next request handshakes at once", async (_name, value) => {
    const { enclave, channel } = setup();
    enclave.handshakes.push(() => channelError("busy", retryAfter(value)));
    expect(await channel.request(call("GET"))).toEqual({ failure: "channelFailed" });
    await echoed(await channel.request(call("GET")));
    expect(enclave.handshakeCount()).toBe(2);
  });

  it("takes the retry time from any answer other than a 200, a gateway's page included", async () => {
    const { enclave, clock, channel } = setup();
    const answers = [
      () => jsonResponse({ error: "busy", detail: 1 }, 429, { "retry-after": "30" }),
      () => new Response("<html>Unavailable</html>", { status: 503, headers: { "content-type": "text/html", "retry-after": "30" } }),
      () => channelError("attestation_unavailable", { "retry-after": "30" }),
    ];
    for (const answer of answers) {
      enclave.handshakes.push(answer);
      const arrival = clock.value;
      expect(await channel.request(call("GET"))).toEqual({ failure: "channelFailed", retryAt: arrival + 30_000 });
      clock.value = arrival + 30_000;
    }
    expect(enclave.handshakeCount()).toBe(3);
  });
});

describe("a tunnel request answered busy", () => {
  it("reaches the caller with the capped retry time, without resend or timer, and leaves the channel in use", async () => {
    fakeTimers();
    const { enclave, clock, channel } = setup();
    await echoed(await channel.request(call("GET")));
    enclave.tunnels.push(() => {
      clock.value += 1_000;
      return channelError("busy", { "retry-after": "3600" });
    });
    const arrival = clock.value + 1_000;
    expect(await channel.request(call("GET"))).toEqual({ failure: "busy", retryAt: arrival + 60_000 });
    expect(vi.getTimerCount()).toBe(0);
    await echoed(await channel.request(call("GET")));
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length]).toEqual([1, 3]);
    expect(enclave.counters()).toEqual([0, 1, 2]);
  });

  it.each(unreadable)("carries no retry time for %s", async (_name, value) => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => channelError("busy", retryAfter(value)));
    expect(await channel.request(call("POST"))).toEqual({ failure: "busy" });
    expect(enclave.tunnelRequests()).toHaveLength(1);
  });
});
