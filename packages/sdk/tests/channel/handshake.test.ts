import { afterEach, describe, expect, it, vi } from "vitest";
import { equalBytes, fromB64u, randomBytes } from "@usewisp/embed-protocol/channelBytes";
import { keyHash } from "@usewisp/embed-protocol/channelKeys";
import type { AttestationEvidence } from "../../src/channelHandshake.js";
import { call, echoed, fakeTimers, gate, setup, until } from "../helpers/channelHarness.js";
import { channelError, hang, jsonResponse } from "../helpers/fakeEnclave.js";
import type { HandshakeScript } from "../helpers/fakeEnclave.js";

const builtIn = vi.hoisted(() => ({ verify: async (_evidence: AttestationEvidence, _signal: AbortSignal): Promise<boolean> => true }));

vi.mock("../../src/verifyHandshake.js", () => ({ embedVerifier: () => ({ verify: (evidence: AttestationEvidence, signal: AbortSignal) => builtIn.verify(evidence, signal) }) }));

afterEach(() => {
  builtIn.verify = async () => true;
});

function verified(verify: typeof builtIn.verify) {
  builtIn.verify = verify;
  return setup({ serviceURL: "https://embed.example", verification: undefined });
}

const attestationFailed = { failure: "attestationFailed" };
const channelFailed = { failure: "channelFailed" };

function answered(change: (answer: Record<string, unknown>) => unknown): HandshakeScript {
  return async (handshake) => jsonResponse(change(await handshake.answer()));
}

describe("checks of the handshake answer", () => {
  it("accept a TDX quote whose report data holds the key hash and this handshake's nonce, also at the minimum length", async () => {
    const { enclave, channel } = setup();
    enclave.handshakes.push(async (handshake) => jsonResponse(await handshake.answer({ length: 632 })));
    expect((await echoed(await channel.request(call("GET")))).method).toBe("GET");
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length]).toEqual([1, 1]);
  });

  it.each([
    ["another nonce", { nonce: randomBytes(32) }],
    ["another key hash", { keyHash: randomBytes(32) }],
    ["a quote shorter than 632 bytes", { length: 631 }],
  ])("stop the instance for good on %s, with no tunnel request and no further handshake", async (_name, quote) => {
    const { enclave, channel } = setup();
    enclave.handshakes.push(async (handshake) => jsonResponse(await handshake.answer(quote)));
    expect(await channel.request(call("GET"))).toEqual(attestationFailed);
    expect(await channel.request(call("POST"))).toEqual(attestationFailed);
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length]).toEqual([1, 0]);
  });

  it("accept an answer carrying keys it does not know, at the top and in info, and still check every field it knows", async () => {
    const { enclave, channel } = setup();
    enclave.handshakes.push(answered((answer) => ({ ...answer, tcb_info: {}, info: { ...(answer.info as Record<string, unknown>), tcb_info: {} } })));
    expect((await echoed(await channel.request(call("GET")))).method).toBe("GET");
    const strict = setup();
    strict.enclave.handshakes.push(answered((answer) => ({ ...answer, info: { compose_hash: "c", tcb_info: {} } })));
    expect(await strict.channel.request(call("GET"))).toEqual(attestationFailed);
  });

  it.each([
    ["a captive portal's page", () => new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } })],
    ["a missing field", answered(({ event_log: _eventLog, ...answer }) => answer)],
    ["another version", answered((answer) => ({ ...answer, v: 2 }))],
    ["a 15-byte channel ID", answered((answer) => ({ ...answer, channel_id: "AAAAAAAAAAAAAAAAAAAA" }))],
    ["a channel ID that is not base64url", answered((answer) => ({ ...answer, channel_id: "AAAAAAAAAAAAAAAAAAAAA+" }))],
    ["a key without 0x04", answered((answer) => ({ ...answer, enclave_key: `A${String(answer.enclave_key).slice(1)}` }))],
    ["a point off the curve", answered((answer) => ({ ...answer, enclave_key: `BA${"A".repeat(85)}` }))],
    ["a quote that is not base64", answered((answer) => ({ ...answer, quote: "not base64!" }))],
    ["an info that is not an object", answered((answer) => ({ ...answer, info: "x" }))],
    ["a JSON array", () => jsonResponse([1])],
  ])("treat a 200 with %s as a verification failure", async (_name, script) => {
    const { enclave, channel } = setup();
    enclave.handshakes.push(script);
    expect(await channel.request(call("GET"))).toEqual(attestationFailed);
    expect(enclave.tunnelRequests()).toHaveLength(0);
  });
});

describe("the built-in verification", () => {
  it("gets the evidence, the expected key hash and the nonce, and decides alone: the client compares no bytes", async () => {
    const evidence: AttestationEvidence[] = [];
    const sent: { nonce?: Uint8Array; answer?: Record<string, unknown> } = {};
    const { enclave, channel } = verified(async (given) => evidence.push(given) > 0);
    enclave.handshakes.push(async (handshake) => {
      sent.nonce = handshake.nonce;
      sent.answer = await handshake.answer({ nonce: randomBytes(32), keyHash: randomBytes(32) });
      return jsonResponse(sent.answer);
    });
    await echoed(await channel.request(call("GET")));
    const [given] = evidence;
    expect(given).toMatchObject({ quote: sent.answer?.quote, eventLog: sent.answer?.event_log, info: { composeHash: "c0ffee", appCompose: "{}" } });
    expect(equalBytes(given?.nonce ?? new Uint8Array(0), sent.nonce ?? new Uint8Array(1))).toBe(true);
    expect(equalBytes(given?.expectedKeyHash ?? new Uint8Array(0), await keyHash(fromB64u(String(sent.answer?.enclave_key)) ?? new Uint8Array(0)))).toBe(true);
  });

  it("refusing stops the instance for good; throwing is a handshake that did not complete", async () => {
    const refusing = verified(async () => false);
    expect(await refusing.channel.request(call("GET"))).toEqual(attestationFailed);
    expect(await refusing.channel.request(call("GET"))).toEqual(attestationFailed);
    expect(refusing.enclave.handshakeCount()).toBe(1);
    const verify = vi.fn<() => Promise<boolean>>().mockRejectedValueOnce(new TypeError("pins unreachable")).mockResolvedValue(true);
    const throwing = verified(verify);
    expect(await throwing.channel.request(call("GET"))).toEqual(channelFailed);
    await echoed(await throwing.channel.request(call("GET")));
    expect(throwing.enclave.handshakeCount()).toBe(2);
  });
});

describe("a handshake that did not complete", () => {
  it.each([
    ["attestation_unavailable", () => channelError("attestation_unavailable")],
    ["bad_handshake", () => channelError("bad_handshake")],
    ["a 5xx", () => new Response("upstream error", { status: 502 })],
    ["a gateway's 403 page", () => new Response("<html>Forbidden</html>", { status: 403, headers: { "content-type": "text/html" } })],
    ["a 404", () => new Response("not found", { status: 404 })],
    ["a lost connection", () => Promise.reject(new TypeError("network error"))],
    ["a body that breaks", () => new Response(new ReadableStream({ pull: (controller) => controller.error(new TypeError("reset")) }))],
    ["a 200 over 1 MiB", () => new Response(new Uint8Array(1_048_577), { status: 200 })],
  ])("fails the request as channelFailed on %s, and the next request tries again", async (_name, script) => {
    const { enclave, channel } = setup();
    enclave.handshakes.push(script);
    expect(await channel.request(call("GET"))).toEqual(channelFailed);
    await echoed(await channel.request(call("GET")));
    expect(enclave.handshakeCount()).toBe(2);
  });

  it("is shared by every request that waited for it, as is a success", async () => {
    const { enclave, channel } = setup();
    enclave.handshakes.push(() => channelError("bad_handshake"));
    expect(await Promise.all([channel.request(call("GET")), channel.request(call("POST"))])).toEqual([channelFailed, channelFailed]);
    const answers = await Promise.all([channel.request(call("GET", "/a")), channel.request(call("POST", "/b")), channel.request(call("PUT", "/c"))]);
    expect(await Promise.all(answers.map(async (answer) => (await echoed(answer)).path))).toEqual(["/a", "/b", "/c"]);
    expect(enclave.handshakeCount()).toBe(2);
    expect(new Set(enclave.opened.map((opened) => opened.channelID)).size).toBe(1);
  });

  it("is not ended by one waiter's abort: only that wait ends", async () => {
    const { enclave, channel } = setup();
    const held = gate();
    let handshakeSignal: AbortSignal | undefined;
    enclave.handshakes.push(async (handshake) => {
      handshakeSignal = handshake.signal;
      await held.opened;
      return jsonResponse(await handshake.answer());
    });
    const caller = new AbortController();
    const abandoned = channel.request(call("GET", "/a", { signal: caller.signal }));
    const waiting = channel.request(call("GET", "/b"));
    await until(() => handshakeSignal !== undefined);
    caller.abort();
    await expect(abandoned).rejects.toMatchObject({ name: "AbortError" });
    expect(handshakeSignal?.aborted).toBe(false);
    held.open();
    expect((await echoed(await waiting)).path).toBe("/b");
    expect(enclave.handshakeCount()).toBe(1);
  });

  it("ends every waiting request on close()", async () => {
    const { enclave, channel } = setup();
    let handshakeSignal: AbortSignal | undefined;
    enclave.handshakes.push((handshake) => {
      handshakeSignal = handshake.signal;
      return hang(handshake.signal);
    });
    const waiting = channel.request(call("GET"));
    await until(() => handshakeSignal !== undefined);
    channel.close();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    await expect(channel.request(call("GET"))).rejects.toMatchObject({ name: "AbortError" });
    expect(handshakeSignal?.aborted).toBe(true);
  });
});

describe("HANDSHAKE_WAIT", () => {
  it("aborts a handshake whose answer has not been read in full, and permits a later attempt", async () => {
    fakeTimers();
    const { enclave, channel } = setup();
    let handshakeSignal: AbortSignal | undefined;
    enclave.handshakes.push((handshake) => {
      handshakeSignal = handshake.signal;
      return hang(handshake.signal);
    });
    const waiting = channel.request(call("GET"));
    await until(() => handshakeSignal !== undefined);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(handshakeSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await waiting).toEqual(channelFailed);
    expect(handshakeSignal?.aborted).toBe(true);
    await echoed(await channel.request(call("GET")));
    expect(enclave.handshakeCount()).toBe(2);
  });

  it("counts from the handshake request, not from the key generation before it", async () => {
    fakeTimers();
    const slow = gate();
    const generate = crypto.subtle.generateKey.bind(crypto.subtle) as (...args: unknown[]) => Promise<unknown>;
    const slowGenerate = async (...args: unknown[]) => {
      await slow.opened;
      return generate(...args);
    };
    const spy = vi.spyOn(crypto.subtle, "generateKey").mockImplementation(slowGenerate as typeof crypto.subtle.generateKey);
    const { enclave, channel } = setup();
    const waiting = channel.request(call("GET"));
    await until(() => spy.mock.calls.length === 1);
    await vi.advanceTimersByTimeAsync(31_000);
    slow.open();
    expect((await echoed(await waiting)).method).toBe("GET");
    expect(enclave.handshakeCount()).toBe(1);
    spy.mockRestore();
  });

  it("ends the handshake even when fetch ignores its signal", async () => {
    fakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>(() => undefined));
    const { channel } = setup({ fetch });
    const waiting = channel.request(call("GET"));
    await until(() => fetch.mock.calls.length === 1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await waiting).toEqual(channelFailed);
  });

  it("aborts the Verifier, ignores its later result and permits a later attempt", async () => {
    fakeTimers();
    const late = gate();
    const signals: AbortSignal[] = [];
    const verify = async (_evidence: AttestationEvidence, signal: AbortSignal) => {
      signals.push(signal);
      if (signals.length === 1) {
        await late.opened;
      }
      return true;
    };
    const { enclave, channel } = verified(verify);
    const waiting = channel.request(call("GET"));
    await until(() => signals.length === 1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await waiting).toEqual(channelFailed);
    expect(signals[0]?.aborted).toBe(true);
    late.open();
    await echoed(await channel.request(call("GET")));
    expect([enclave.handshakeCount(), signals.length]).toEqual([2, 2]);
  });

  it("is measured by the wall clock too, so time asleep counts, and an answer at exactly HANDSHAKE_WAIT is in time", async () => {
    const boundary = setup();
    boundary.enclave.handshakes.push(async (handshake) => {
      boundary.clock.value += 30_000;
      return jsonResponse(await handshake.answer());
    });
    expect((await echoed(await boundary.channel.request(call("GET")))).method).toBe("GET");
    const { enclave, clock, channel } = setup();
    enclave.handshakes.push(async (handshake) => {
      clock.value += 30_001;
      return jsonResponse(await handshake.answer());
    });
    expect(await channel.request(call("GET"))).toEqual(channelFailed);
    const verify = async () => {
      sleepy.clock.value += 30_001;
      return true;
    };
    const sleepy = verified(verify);
    expect(await sleepy.channel.request(call("GET"))).toEqual(channelFailed);
    enclave.handshakes.push(() => {
      clock.value += 60_000;
      return new Response("<html>portal</html>");
    });
    expect(await channel.request(call("GET"))).toEqual(attestationFailed);
  });
});
