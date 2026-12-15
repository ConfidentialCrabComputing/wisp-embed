import { sseFrame } from "@usewisp/embed-protocol/sse";
import type { RealtimeEvent } from "@usewisp/embed-protocol/realtimeDictation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChunkUploader } from "../src/realtimeChunks.js";
import { commitWaitMs, finalWaitMs, followRealtime } from "../src/realtimeSession.js";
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

function fakeTransport(eventAnswers: (() => Answer)[], stopAnswer: () => Answer = () => new Response(null, { status: 204 })): { transport: Transport; sent: Sent[] } {
  const sent: Sent[] = [];
  const transport = {
    send: async (path: string, init: SendInit): Promise<Answer> => {
      sent.push({ method: init.method, path });
      init.onSent?.();
      if (path.includes("/events")) {
        const next = eventAnswers.shift();
        if (next) {
          return next();
        }
        return streamOf([], true);
      }
      if (path.endsWith("/stop")) {
        return stopAnswer();
      }
      return new Response(null, { status: 204 });
    },
  } as unknown as Transport;
  return { transport, sent };
}

function follow(transport: Transport) {
  const uploader = createChunkUploader({ onFailed: () => undefined });
  uploader.push(new Uint8Array(4), Date.now());
  const texts: string[] = [];
  const session = followRealtime({ transport, assistantID: "a", dictationID: "d" }, "acc", uploader, { onText: (text) => texts.push(text), onStopNeeded: () => undefined });
  return { session, texts };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("an accepted realtime dictation", () => {
  it("fails with noCommit 30 seconds after the stop is acknowledged, and frees the dictation", async () => {
    const { transport, sent } = fakeTransport([]);
    const { session } = follow(transport);
    session.stop();
    await vi.advanceTimersByTimeAsync(commitWaitMs - 100);
    expect(sent.filter((request) => request.method === "DELETE")).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    await expect(session.ended).resolves.toEqual({ kind: "failed", text: "", reason: "noCommit" });
    expect(sent.filter((request) => request.method === "DELETE")).toEqual([{ method: "DELETE", path: "/v1/assistants/a/realtime-dictations/d" }]);
  });

  it("fails with audioWaited when the stop has no acknowledgement 10 seconds after it first left", async () => {
    const { transport, sent } = fakeTransport([], () => ({ failure: "responseLost" }));
    const { session } = follow(transport);
    session.stop();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(sent.filter((request) => request.path.endsWith("/stop")).length).toBeGreaterThan(2);
    await vi.advanceTimersByTimeAsync(1_200);
    await expect(session.ended).resolves.toEqual({ kind: "failed", text: "", reason: "audioWaited" });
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
    const { session, texts } = follow(transport);
    await vi.advanceTimersByTimeAsync(finalWaitMs + 100);
    expect(texts).toEqual(["Bonjour"]);
    await expect(session.ended).resolves.toEqual({ kind: "failed", text: "Bonjour", reason: "noFinal" });
  });

  it("resumes a broken event stream after the last event applied", async () => {
    const { transport, sent } = fakeTransport([() => streamOf([{ type: "partial", eventID: 4, offset: 0, text: "Hi" }], false), () => streamOf([{ type: "final", eventID: 7, text: "Hi there", confirmed: true }], false)]);
    const { session } = follow(transport);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(session.ended).resolves.toEqual({ kind: "final", text: "Hi there", confirmed: true });
    expect(sent.filter((request) => request.path.includes("/events")).map((request) => request.path.split("after=")[1])).toEqual(["0", "4"]);
  });

  it("resumes after a lost answer, and ends on an expired result or a failed channel", async () => {
    const lost = fakeTransport([() => ({ failure: "responseLost" }), () => Response.json({ error: "dictationExpired" }, { status: 410 })]);
    const first = follow(lost.transport).session;
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first.ended).resolves.toEqual({ kind: "failed", text: "", reason: "dictationExpired" });
    const failed = fakeTransport([() => ({ failure: "channelFailed" })]);
    const second = follow(failed.transport).session;
    await vi.advanceTimersByTimeAsync(100);
    await expect(second.ended).resolves.toEqual({ kind: "failed", text: "", reason: "channelFailed" });
  });

  it("ends with the uploader's failure, and a cancel sends one DELETE and settles nothing", async () => {
    const { transport, sent } = fakeTransport([]);
    const { session } = follow(transport);
    session.fail("audioWaited");
    await expect(session.ended).resolves.toEqual({ kind: "failed", text: "", reason: "audioWaited" });
    const other = fakeTransport([]);
    const cancelled = follow(other.transport).session;
    cancelled.cancel();
    cancelled.cancel();
    await vi.advanceTimersByTimeAsync(100);
    expect(other.sent.filter((request) => request.method === "DELETE")).toHaveLength(1);
    expect(sent.filter((request) => request.method === "DELETE")).toHaveLength(1);
  });
});
