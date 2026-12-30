import { sseFrame } from "@usewisp/embed-protocol/sse";
import type { RealtimeEvent } from "@usewisp/embed-protocol/realtimeDictation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChunkUploader } from "../src/realtimeChunks.js";
import { commitWaitMs, finalWaitMs, followAcceptedDictation } from "../src/acceptedDictation.js";
import type { Answer, SendInit, Transport } from "../src/transport.js";

interface Sent {
  method: string;
  path: string;
}

function streamOf(events: RealtimeEvent[], keepOpen: boolean): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const event of events) {
        controller.enqueue(encoder.encode(sseFrame(String(event.eventID), JSON.stringify(event))));
      }
      if (!keepOpen) {
        controller.close();
      }
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function liveStream(): { response: () => Response; push: (event: RealtimeEvent) => void } {
  const encoder = new TextEncoder();
  let push: (event: RealtimeEvent) => void = () => undefined;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      push = (event) => controller.enqueue(encoder.encode(sseFrame(String(event.eventID), JSON.stringify(event))));
    },
  });
  return { response: () => new Response(body, { headers: { "content-type": "text/event-stream" } }), push: (event) => push(event) };
}

function stopAnswers(answers: ((init: SendInit) => Answer | Promise<Answer>)[]): (init: SendInit) => Answer | Promise<Answer> {
  return (init) => (answers.shift() ?? (() => new Response(null, { status: 204 })))(init);
}

function heldUntilAborted(aborted: { at?: number }): (init: SendInit) => Promise<Answer> {
  return (init) =>
    new Promise((resolve) =>
      init.signal?.addEventListener("abort", () => {
        aborted.at = Date.now();
        resolve({ failure: "aborted" });
      }),
    );
}

const lostAnswer = (): Answer => ({ failure: "responseLost" });
const ended = (): Answer => Response.json({ error: "dictationEnded" }, { status: 409 });

function rawStream(frames: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

interface FakeOptions {
  stopLeaves?: false;
  chunkAnswer?: () => Answer;
}

function fakeTransport(eventAnswers: (() => Answer)[], stopAnswer: (init: SendInit) => Answer | Promise<Answer> = () => new Response(null, { status: 204 }), options: FakeOptions = {}): { transport: Transport; sent: Sent[] } {
  const sent: Sent[] = [];
  const transport = {
    send: async (path: string, init: SendInit): Promise<Answer> => {
      sent.push({ method: init.method, path });
      if (path.endsWith("/stop") && options.stopLeaves === false) {
        return new Promise<Answer>(() => undefined);
      }
      init.onSent?.();
      if (path.includes("/chunks/") && options.chunkAnswer) {
        return options.chunkAnswer();
      }
      if (path.includes("/events")) {
        const next = eventAnswers.shift();
        if (next) {
          return next();
        }
        return streamOf([], true);
      }
      if (path.endsWith("/stop")) {
        return stopAnswer(init);
      }
      return new Response(null, { status: 204 });
    },
  } as unknown as Transport;
  return { transport, sent };
}

function follow(transport: Transport) {
  const uploader = createChunkUploader({ onFailed: (failure) => dictation.uploadFailed(failure) });
  uploader.push(new Uint8Array(4), Date.now());
  const texts: string[] = [];
  const stopsNeeded: number[] = [];
  const dictation = followAcceptedDictation({ transport, assistantID: "a", dictationID: "d" }, "acc", uploader, { onText: (text) => texts.push(text), onStopNeeded: () => stopsNeeded.push(Date.now()) });
  return { dictation, texts, stopsNeeded };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("an accepted realtime dictation", () => {
  it("ends with the final text and the reset of a limit event when the service commits on its own at a spent allowance", async () => {
    const retryAt = "2026-12-22T00:00:00.000Z";
    const { transport } = fakeTransport([() => streamOf([{ type: "limit", eventID: 1, retryAt }, { type: "commit", eventID: 2 }, { type: "final", eventID: 3, text: "Bonjour.", confirmed: false }], true)]);
    const { dictation, stopsNeeded } = follow(transport);
    await vi.advanceTimersByTimeAsync(10);
    expect(stopsNeeded).toHaveLength(1);
    expect(await dictation.ended).toEqual({ kind: "final", text: "Bonjour.", confirmed: false, retryAt });
  });

  it("keeps no reset from a limit event without one, or with one that is not a time", async () => {
    const { transport } = fakeTransport([() => rawStream([sseFrame("1", JSON.stringify({ type: "limit", eventID: 1, retryAt: "soon" })), sseFrame("2", JSON.stringify({ type: "final", eventID: 2, text: "Oui.", confirmed: true }))])]);
    const { dictation } = follow(transport);
    await vi.advanceTimersByTimeAsync(10);
    expect(await dictation.ended).toStrictEqual({ kind: "final", text: "Oui.", confirmed: true });
  });

  it("fails with noCommit 30 seconds after the stop is acknowledged, and frees the dictation", async () => {
    const { transport, sent } = fakeTransport([]);
    const { dictation } = follow(transport);
    dictation.stop();
    await vi.advanceTimersByTimeAsync(commitWaitMs - 100);
    expect(sent.filter((request) => request.method === "DELETE")).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    await expect(dictation.ended).resolves.toEqual({ kind: "failed", text: "", reason: "noCommit" });
    expect(sent.filter((request) => request.method === "DELETE")).toEqual([{ method: "DELETE", path: "/v1/assistants/a/realtime-dictations/d" }]);
  });

  it("fails with audioWaited when the stop has no acknowledgement 10 seconds after it first left", async () => {
    const { transport, sent } = fakeTransport([], () => ({ failure: "responseLost" }));
    const { dictation } = follow(transport);
    dictation.stop();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(sent.filter((request) => request.path.endsWith("/stop")).length).toBeGreaterThan(2);
    await vi.advanceTimersByTimeAsync(1_200);
    await expect(dictation.ended).resolves.toEqual({ kind: "failed", text: "", reason: "audioWaited" });
  });

  it("fails with noFinal 15 seconds after the commit event, keeping the partial text", async () => {
    const { transport } = fakeTransport([
      () =>
        streamOf(
          [
            { type: "partial", eventID: 1, offset: 0, text: "Bonjour" },
            { type: "commit", eventID: 2 },
          ],
          true,
        ),
    ]);
    const { dictation, texts } = follow(transport);
    await vi.advanceTimersByTimeAsync(finalWaitMs + 100);
    expect(texts).toEqual(["Bonjour"]);
    await expect(dictation.ended).resolves.toEqual({ kind: "failed", text: "Bonjour", reason: "noFinal" });
  });

  it("resumes a broken event stream after the last event applied", async () => {
    const { transport, sent } = fakeTransport([() => streamOf([{ type: "partial", eventID: 4, offset: 0, text: "Hi" }], false), () => streamOf([{ type: "final", eventID: 7, text: "Hi there", confirmed: true }], false)]);
    const { dictation } = follow(transport);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(dictation.ended).resolves.toEqual({ kind: "final", text: "Hi there", confirmed: true });
    expect(sent.filter((request) => request.path.includes("/events")).map((request) => request.path.split("after=")[1])).toEqual(["0", "4"]);
  });

  it("resumes after a lost answer, and ends on an expired result or a failed channel", async () => {
    const lost = fakeTransport([() => ({ failure: "responseLost" }), () => Response.json({ error: "dictationExpired" }, { status: 410 })]);
    const first = follow(lost.transport).dictation;
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first.ended).resolves.toEqual({ kind: "failed", text: "", reason: "dictationExpired" });
    const failed = fakeTransport([() => ({ failure: "channelFailed" })]);
    const second = follow(failed.transport).dictation;
    await vi.advanceTimersByTimeAsync(100);
    await expect(second.ended).resolves.toEqual({ kind: "failed", text: "", reason: "channelFailed" });
  });

  it("keeps reading the events after a dictationEnded refusal of a stop sent again after a lost answer, and returns the final text", async () => {
    const events = liveStream();
    const { transport, sent } = fakeTransport([events.response], stopAnswers([lostAnswer, ended]));
    const { dictation } = follow(transport);
    dictation.stop();
    await vi.advanceTimersByTimeAsync(1_200);
    expect(sent.filter((request) => request.path.endsWith("/stop"))).toHaveLength(2);
    expect(sent.filter((request) => request.method === "DELETE")).toEqual([]);
    events.push({ type: "commit", eventID: 1 });
    events.push({ type: "final", eventID: 2, text: "Bonjour à tous", confirmed: true });
    await expect(dictation.ended).resolves.toEqual({ kind: "final", text: "Bonjour à tous", confirmed: true });
    expect(sent.filter((request) => request.path.endsWith("/stop"))).toHaveLength(2);
  });

  it("aborts a stop sent again when the commit event comes first, and sends no other stop", async () => {
    const events = liveStream();
    const resent: { at?: number } = {};
    const { transport, sent } = fakeTransport([events.response], stopAnswers([lostAnswer, heldUntilAborted(resent)]));
    const { dictation } = follow(transport);
    dictation.stop();
    await vi.advanceTimersByTimeAsync(600);
    expect(sent.filter((request) => request.path.endsWith("/stop"))).toHaveLength(2);
    events.push({ type: "commit", eventID: 1 });
    const committedAt = Date.now();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(resent.at).toBe(committedAt);
    expect(sent.filter((request) => request.path.endsWith("/stop"))).toHaveLength(2);
    events.push({ type: "final", eventID: 2, text: "ok", confirmed: true });
    await expect(dictation.ended).resolves.toEqual({ kind: "final", text: "ok", confirmed: true });
  });

  it("sends no stop again when the commit event comes after a lost answer", async () => {
    const events = liveStream();
    const { transport, sent } = fakeTransport([events.response], stopAnswers([lostAnswer]));
    const { dictation } = follow(transport);
    dictation.stop();
    await vi.advanceTimersByTimeAsync(100);
    events.push({ type: "commit", eventID: 1 });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sent.filter((request) => request.path.endsWith("/stop"))).toHaveLength(1);
    events.push({ type: "final", eventID: 2, text: "ok", confirmed: true });
    await expect(dictation.ended).resolves.toEqual({ kind: "final", text: "ok", confirmed: true });
  });

  it("fails on a dictationEnded refusal of the first stop, and on another refusal after a lost answer", async () => {
    const refused = fakeTransport([], stopAnswers([ended]));
    const first = follow(refused.transport).dictation;
    first.stop();
    await vi.advanceTimersByTimeAsync(100);
    await expect(first.ended).resolves.toEqual({ kind: "failed", text: "", reason: "dictationEnded" });
    const invalid = fakeTransport([], stopAnswers([lostAnswer, () => Response.json({ error: "invalidStop" }, { status: 409 })]));
    const second = follow(invalid.transport).dictation;
    second.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(second.ended).resolves.toEqual({ kind: "failed", text: "", reason: "dictationEnded" });
  });

  it("fails with the partial text when the stop has not left 10 seconds after every chunk was acknowledged", async () => {
    const { transport } = fakeTransport([() => streamOf([{ type: "partial", eventID: 1, offset: 0, text: "Bonjour" }], true)], undefined, { stopLeaves: false });
    const { dictation } = follow(transport);
    await vi.advanceTimersByTimeAsync(100);
    dictation.stop();
    await vi.advanceTimersByTimeAsync(9_800);
    let settled = false;
    void dictation.ended.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    await expect(dictation.ended).resolves.toEqual({ kind: "failed", text: "Bonjour", reason: "audioWaited" });
  });

  it("fails with channelFailed or chunkRefused as the chunk answer says", async () => {
    const answers: [() => Answer, string][] = [
      [() => ({ failure: "channelFailed" }), "channelFailed"],
      [() => Response.json({ error: "invalidChunk" }, { status: 400 }), "chunkRefused"],
    ];
    for (const [chunkAnswer, reason] of answers) {
      const { transport } = fakeTransport([], undefined, { chunkAnswer });
      const { dictation } = follow(transport);
      await vi.advanceTimersByTimeAsync(100);
      await expect(dictation.ended).resolves.toEqual({ kind: "failed", text: "", reason });
    }
  });

  it("stops the capture on a chunk refused with dictationEnded and ends with the failure the event stream gives", async () => {
    const events = liveStream();
    const { transport, sent } = fakeTransport([events.response], undefined, { chunkAnswer: ended });
    const { dictation, stopsNeeded } = follow(transport);
    await vi.advanceTimersByTimeAsync(100);
    expect(stopsNeeded).toHaveLength(1);
    dictation.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent.filter((request) => request.path.endsWith("/stop") || request.method === "DELETE")).toEqual([]);
    events.push({ type: "failed", eventID: 1, reason: "providerFailed" });
    await expect(dictation.ended).resolves.toEqual({ kind: "failed", text: "", reason: "providerFailed" });
  });

  it("fails with dictationEnded 15 seconds after a chunk refused with dictationEnded when no event tells why", async () => {
    const { transport } = fakeTransport([], undefined, { chunkAnswer: ended });
    const { dictation } = follow(transport);
    await vi.advanceTimersByTimeAsync(finalWaitMs + 200);
    await expect(dictation.ended).resolves.toEqual({ kind: "failed", text: "", reason: "dictationEnded" });
  });

  it("fails as a protocol error on an event ID that is not a positive safe integer, even of an unknown type", async () => {
    for (const eventID of [1.5, 0, -1, 2 ** 53]) {
      const { transport } = fakeTransport([() => rawStream([sseFrame(String(eventID), JSON.stringify({ type: "newKind", eventID }))])]);
      const { dictation } = follow(transport);
      await vi.advanceTimersByTimeAsync(100);
      await expect(dictation.ended).resolves.toEqual({ kind: "failed", text: "", reason: "protocolError" });
    }
  });

  it("ends with the uploader's failure, and a cancel sends one DELETE and settles nothing", async () => {
    const { transport, sent } = fakeTransport([]);
    const { dictation } = follow(transport);
    dictation.uploadFailed("audioWaited");
    await expect(dictation.ended).resolves.toEqual({ kind: "failed", text: "", reason: "audioWaited" });
    const other = fakeTransport([]);
    const cancelled = follow(other.transport).dictation;
    cancelled.cancel();
    cancelled.cancel();
    await vi.advanceTimersByTimeAsync(100);
    expect(other.sent.filter((request) => request.method === "DELETE")).toHaveLength(1);
    expect(sent.filter((request) => request.method === "DELETE")).toHaveLength(1);
  });
});
