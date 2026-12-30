import { sseFrame } from "@usewisp/embed-protocol/sse";
import type { RealtimeEvent } from "@usewisp/embed-protocol/realtimeDictation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistantClient } from "../src/client.js";
import type { AssistantClient } from "../src/client.js";
import type { DictationSnapshot } from "../src/dictation.js";
import { installFakeMicrophone } from "./helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "./helpers/fakeMicrophone.js";
import { sealedFetch } from "./helpers/sealedFetch.js";

const webm = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...Array.from({ length: 4_096 }, (_, index) => index % 256)]);
const getSessionToken = async () => ({ token: "wst_test", expiresIn: 900 });
const acceptanceID = "7b0c6a52-8f4e-4a8e-9a43-0d5f3f6b2c11";
const capabilities = { maxMessageBytes: 16_384, images: { readable: false, mediaTypes: [], maxImageBytes: 0, maxImagesPerMessage: 0 }, dictation: true, realtimeDictation: true, realtimeLanguages: ["en", "fr", "x-bad"] };

interface FakeService {
  starts: { dictationID: string; body: unknown }[];
  deletes: string[];
  chunks: { index: number; bytes: number }[];
  stops: unknown[];
  clips: string[];
  eventReads: number[];
  send: (event: RealtimeEvent) => void;
  sendRaw: (frame: string) => void;
  stopAnswer: () => Response;
  deleteAnswer: (init: RequestInit | undefined) => Response | Promise<Response>;
}

let client: AssistantClient | undefined;
let microphone: FakeMicrophone | undefined;

afterEach(() => {
  vi.useRealTimers();
  client?.close();
  client = undefined;
  microphone?.uninstall();
  microphone = undefined;
});

function serve(startAnswer: () => Response | Promise<Response>, tokens = getSessionToken): FakeService {
  const service: FakeService = { starts: [], deletes: [], chunks: [], stops: [], clips: [], eventReads: [], send: () => undefined, sendRaw: () => undefined, stopAnswer: () => new Response(null, { status: 204 }), deleteAnswer: () => new Response(null, { status: 204 }) };
  const sent: RealtimeEvent[] = [];
  let push: ((event: RealtimeEvent) => void) | undefined;
  let pushRaw: ((frame: string) => void) | undefined;
  service.send = (event) => {
    sent.push(event);
    push?.(event);
  };
  service.sendRaw = (frame) => pushRaw?.(frame);
  const inner: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init?.method ?? "GET";
    if (path.endsWith("/capabilities")) {
      return Response.json(capabilities);
    }
    if (path.endsWith("/dictations")) {
      service.clips.push(url.search);
      return Response.json({ text: "from the clip" });
    }
    const body = new Uint8Array(await new Response(init?.body).arrayBuffer());
    const chunk = /\/chunks\/(\d+)$/.exec(path);
    if (chunk) {
      service.chunks.push({ index: Number(chunk[1]), bytes: body.byteLength });
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/stop")) {
      service.stops.push(JSON.parse(new TextDecoder().decode(body)));
      return service.stopAnswer();
    }
    if (path.endsWith("/events")) {
      const after = Number(url.searchParams.get("after"));
      service.eventReads.push(after);
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          const write = (event: RealtimeEvent) => {
            controller.enqueue(encoder.encode(sseFrame(String(event.eventID), JSON.stringify(event))));
            if (event.type === "final" || event.type === "failed") {
              controller.close();
              push = undefined;
            }
          };
          for (const event of sent.filter((event) => event.eventID > after)) {
            write(event);
          }
          push = write;
          pushRaw = (frame) => controller.enqueue(encoder.encode(frame));
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    }
    const dictationID = path.split("/").at(-1) ?? "";
    if (method === "DELETE") {
      service.deletes.push(dictationID);
      return service.deleteAnswer(init);
    }
    service.starts.push({ dictationID, body: JSON.parse(new TextDecoder().decode(body)) });
    return startAnswer();
  };
  client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken: tokens, fetch: sealedFetch(inner), verification: "off" });
  return service;
}

function snapshot(): DictationSnapshot {
  return client?.dictation.getSnapshot() ?? { state: "idle", level: 0 };
}

async function settled(): Promise<DictationSnapshot> {
  await vi.waitFor(() => expect(snapshot().state).toBe("idle"), { timeout: 5_000 });
  return snapshot();
}

const accepted = () => Response.json({ acceptanceID });

describe("realtime dictation in the SDK", () => {
  it("streams the audio once accepted, shows partial text, stops after every chunk is acknowledged and returns the final text", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(accepted);
    await client?.dictation.start({ language: "fr_FR", roomBytes: 40_000 });
    microphone.emit(3_200 * 2 + 100);
    await vi.waitFor(() => expect(snapshot().partialText).toBe(""));
    expect(service.starts).toEqual([{ dictationID: expect.stringMatching(/^[0-9a-f-]{36}$/), body: { language: "fr", roomBytes: 16_384 } }]);
    await vi.waitFor(() => expect(service.chunks.map((chunk) => chunk.index).sort((first, second) => first - second)).toEqual([0, 1]));
    service.send({ type: "partial", eventID: 1, offset: 0, text: "Bonjour" });
    await vi.waitFor(() => expect(snapshot().partialText).toBe("Bonjour"));
    expect(snapshot().state).toBe("recording");
    client?.dictation.stop();
    expect(snapshot().state).toBe("transcribing");
    await vi.waitFor(() => expect(service.stops).toEqual([{ lastIndex: 2 }]));
    expect(service.chunks.map((chunk) => chunk.bytes)).toEqual([6_400, 6_400, 6_400]);
    service.send({ type: "commit", eventID: 2 });
    service.send({ type: "final", eventID: 3, text: "Bonjour à tous", confirmed: true });
    expect((await settled()).result).toEqual({ kind: "text", text: "Bonjour à tous", confirmed: true });
    await vi.waitFor(() => expect(service.deletes).toEqual([service.starts[0]?.dictationID]));
    expect(service.clips).toEqual([]);
    expect(microphone.stoppedTracks).toBe(2);
  });

  it("goes on as a clip that names the abandoned ID when the start is refused", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(() => Response.json({ error: "realtimeFull" }, { status: 503 }));
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    microphone.emit(3_200);
    await vi.waitFor(() => expect(service.deletes).toHaveLength(1));
    const dictationID = service.starts[0]?.dictationID ?? "";
    expect(service.deletes).toEqual([dictationID]);
    expect(snapshot().state).toBe("recording");
    client?.dictation.stop();
    expect((await settled()).result).toEqual({ kind: "text", text: "from the clip", confirmed: true });
    expect(service.clips).toEqual([`?replaces=${dictationID}`]);
    expect(service.chunks).toEqual([]);
  });

  it("ends with the allowance refusal and its reset, without a clip, when the start finds the daily allowance spent", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const retryAt = "2026-12-22T00:00:00.000Z";
    const service = serve(() => Response.json({ error: "dictationBudgetExhausted", retryAt }, { status: 429, headers: { "retry-after": "600" } }));
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    microphone.emit(3_200);
    expect((await settled()).result).toEqual({ kind: "refused", reason: "dictationBudgetExhausted", retryAt });
    expect(service.deletes).toEqual([service.starts[0]?.dictationID]);
    expect(service.clips).toEqual([]);
    expect(microphone.stoppedTracks).toBe(2);
  });

  it("goes on as a clip after another 429 refusal of the start", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(() => Response.json({ error: "tooManyStarts" }, { status: 429, headers: { "retry-after": "5" } }));
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    microphone.emit(3_200);
    await vi.waitFor(() => expect(service.deletes).toHaveLength(1));
    client?.dictation.stop();
    expect((await settled()).result).toEqual({ kind: "text", text: "from the clip", confirmed: true });
    expect(service.clips).toHaveLength(1);
  });

  it("holds the clip of a stop before the answer, and sends it naming the ID when the start gives up", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    let refuse: () => void = () => undefined;
    const service = serve(() => new Promise((resolve) => (refuse = () => resolve(Response.json({ error: "tooManyStarts" }, { status: 429 })))));
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(service.starts).toHaveLength(1));
    client?.dictation.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(service.clips).toEqual([]);
    refuse();
    expect((await settled()).result).toEqual({ kind: "text", text: "from the clip", confirmed: true });
    expect(service.clips).toEqual([`?replaces=${service.starts[0]?.dictationID ?? ""}`]);
  });

  it.each([3_500, 5_500, 11_000])("gives up a start whose acceptance comes %i ms late on the clock while the timers are late, sends no audio and no stop, and goes on as a clip", async (delayMs) => {
    microphone = installFakeMicrophone({ bytes: webm });
    let accept: () => void = () => undefined;
    const service = serve(() => new Promise((resolve) => (accept = () => resolve(accepted()))));
    vi.useFakeTimers({ toFake: ["Date"] });
    await client?.dictation.start({ language: "fr", roomBytes: 4_096 });
    await vi.waitFor(() => expect(service.starts).toHaveLength(1));
    microphone.emit(3_200);
    vi.setSystemTime(Date.now() + delayMs);
    accept();
    await vi.waitFor(() => expect(service.deletes).toHaveLength(1));
    client?.dictation.stop();
    expect((await settled()).result).toEqual({ kind: "text", text: "from the clip", confirmed: true });
    const dictationID = service.starts[0]?.dictationID ?? "";
    expect(service.deletes).toEqual([dictationID]);
    expect(service.clips).toEqual([`?replaces=${dictationID}`]);
    expect(service.chunks).toEqual([]);
    expect(service.stops).toEqual([]);
  });

  it("records a plain clip without a language, with a language not in the list, with too little room, or when the AudioWorklet cannot load", async () => {
    for (const [options, failWorklet] of [[undefined, false], [{ language: "pl", roomBytes: 8_000 }, false], [{ language: "fr", roomBytes: 2_047 }, false], [{ language: "fr", roomBytes: 8_000 }, true]] as const) {
      microphone = installFakeMicrophone({ bytes: webm, failWorklet });
      const service = serve(accepted);
      await client?.dictation.start(options);
      await vi.waitFor(() => expect(snapshot().state).toBe("recording"));
      client?.dictation.stop();
      expect((await settled()).result).toEqual({ kind: "text", text: "from the clip", confirmed: true });
      expect(service.starts).toEqual([]);
      expect(service.clips).toEqual([""]);
      client?.close();
      microphone.uninstall();
    }
  });

  it("records a clip, with no realtime start, when the AudioContext stays suspended", async () => {
    microphone = installFakeMicrophone({ bytes: webm, suspended: true });
    const service = serve(accepted);
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    expect(snapshot().state).toBe("recording");
    client?.dictation.stop();
    expect((await settled()).result).toEqual({ kind: "text", text: "from the clip", confirmed: true });
    expect([service.starts, service.clips, microphone.stoppedTracks]).toEqual([[], [""], 1]);
  });

  it("stops the tracks and closes the AudioContext at once on cancel() or close() while the AudioWorklet loads, and records nothing once it loads", async () => {
    for (const end of ["cancel", "close"] as const) {
      let load: () => void = () => undefined;
      microphone = installFakeMicrophone({ bytes: webm, holdWorklet: new Promise((resolve) => (load = resolve)) });
      const service = serve(accepted);
      const starting = client?.dictation.start({ language: "en", roomBytes: 4_096 });
      await vi.waitFor(() => expect(microphone?.moduleLoads).toBe(1));
      if (end === "cancel") {
        client?.dictation.cancel();
      } else {
        client?.close();
      }
      expect([snapshot().state, microphone.stoppedTracks, microphone.closedContexts]).toEqual(["idle", 1, 1]);
      load();
      await starting;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect([snapshot().state, microphone.recorders, microphone.worklets, microphone.closedContexts, service.starts, service.chunks, service.clips]).toEqual(["idle", 0, 0, 1, [], [], []]);
      client?.close();
      microphone.uninstall();
    }
  });

  it("sends the stop but keeps the final text not confirmed, with captureIncomplete, when the AudioWorklet does not confirm its flush", async () => {
    microphone = installFakeMicrophone({ bytes: webm, flushLost: true });
    const service = serve(accepted);
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(service.eventReads).toEqual([0]));
    microphone.emit(3_200);
    client?.dictation.stop();
    await vi.waitFor(() => expect(service.stops).toEqual([{ lastIndex: 0 }]));
    service.send({ type: "final", eventID: 1, text: "Bonjour", confirmed: true });
    expect((await settled()).result).toEqual({ kind: "text", text: "Bonjour", confirmed: false, reason: "captureIncomplete" });
  });

  it("stops capture on an idle event and sends the stop", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(accepted);
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(snapshot().partialText).toBe(""));
    microphone.emit(3_200);
    await vi.waitFor(() => expect(service.chunks).toHaveLength(1));
    service.send({ type: "idle", eventID: 1 });
    await vi.waitFor(() => expect(service.stops).toEqual([{ lastIndex: 0 }]));
    expect(snapshot().state).toBe("transcribing");
    service.send({ type: "final", eventID: 2, text: "", confirmed: true });
    expect((await settled()).result).toEqual({ kind: "text", text: "", confirmed: true });
  });

  it("keeps the partial text, not confirmed, when the dictation fails", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(accepted);
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(service.eventReads).toEqual([0]));
    service.send({ type: "partial", eventID: 1, offset: 0, text: "Create a link" });
    service.send({ type: "failed", eventID: 2, reason: "providerFailed" });
    expect((await settled()).result).toEqual({ kind: "text", text: "Create a link", confirmed: false, reason: "providerFailed" });
  });

  it("sends a DELETE and drops the text when the End User cancels", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(accepted);
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(snapshot().partialText).toBe(""));
    service.send({ type: "partial", eventID: 1, offset: 0, text: "secret" });
    await vi.waitFor(() => expect(snapshot().partialText).toBe("secret"));
    client?.dictation.cancel();
    expect(snapshot()).toEqual({ state: "idle", level: 0 });
    await vi.waitFor(() => expect(service.deletes).toHaveLength(1));
    expect(microphone.stoppedTracks).toBe(2);
  });

  it("lets the DELETE of an accepted dictation reach the service on close(), and refuses new work at once", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    let answerDelete: () => void = () => undefined;
    const service = serve(accepted);
    service.deleteAnswer = () => new Promise((resolve) => (answerDelete = () => resolve(new Response(null, { status: 204 }))));
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(snapshot().partialText).toBe(""));
    const closing = client;
    closing?.close();
    expect(microphone.stoppedTracks).toBe(2);
    await vi.waitFor(() => expect(service.deletes).toEqual([service.starts[0]?.dictationID]));
    await expect(closing?.capabilities()).rejects.toThrow();
    answerDelete();
  });

  it("aborts a DELETE still under way 2 seconds after close()", { timeout: 10_000 }, async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(accepted);
    let abortedAt = 0;
    service.deleteAnswer = (init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => {
          abortedAt = Date.now();
          reject(new DOMException("aborted", "AbortError"));
        }),
      );
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(snapshot().partialText).toBe(""));
    const closedAt = Date.now();
    client?.close();
    await vi.waitFor(() => expect(abortedAt).toBeGreaterThan(0), { timeout: 5_000 });
    expect(abortedAt - closedAt).toBeGreaterThanOrEqual(1_900);
    expect(abortedAt - closedAt).toBeLessThan(3_000);
  });

  it("renews the Session Token and sends the DELETE again when cancel() meets tokenExpired", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    let renewals = 0;
    const service = serve(accepted, async () => {
      renewals += 1;
      return { token: `wst_${renewals}`, expiresIn: 900 };
    });
    service.deleteAnswer = (init) => {
      if (new Headers(init?.headers).get("authorization") === "Bearer wst_1") {
        return Response.json({ error: "tokenExpired" }, { status: 401 });
      }
      return new Response(null, { status: 204 });
    };
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(snapshot().partialText).toBe(""));
    client?.dictation.cancel();
    const dictationID = service.starts[0]?.dictationID;
    await vi.waitFor(() => expect(service.deletes).toEqual([dictationID, dictationID]));
    expect(renewals).toBe(2);
  });

  it("sends the start again when its answer is lost, under the same dictation ID", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    let calls = 0;
    const service = serve(() => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError("network");
      }
      return accepted();
    });
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(snapshot().partialText).toBe(""));
    expect(service.starts).toHaveLength(2);
    expect(service.starts[1]?.dictationID).toBe(service.starts[0]?.dictationID);
    client?.dictation.cancel();
  });

  it("gives up on realtime 3 seconds after the start left, and goes on as a clip naming the ID", { timeout: 10_000 }, async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(() => new Promise<Response>(() => undefined));
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    const startedAt = Date.now();
    await vi.waitFor(() => expect(service.deletes).toHaveLength(1), { timeout: 6_000 });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(2_900);
    expect(snapshot().state).toBe("recording");
    client?.dictation.stop();
    expect((await settled()).result).toEqual({ kind: "text", text: "from the clip", confirmed: true });
    expect(service.clips).toEqual([`?replaces=${service.starts[0]?.dictationID ?? ""}`]);
  });

  it("goes on as a clip when the allowance refusal of the start is read after the deadline", { timeout: 10_000 }, async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const late = () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          timer = setTimeout(() => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ error: "dictationBudgetExhausted", retryAt: "2026-12-22T00:00:00.000Z" })));
            controller.close();
          }, 3_300);
        },
        cancel: () => clearTimeout(timer),
      });
      return new Response(body, { status: 429, headers: { "content-type": "application/json" } });
    };
    const service = serve(late);
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(service.deletes).toHaveLength(1), { timeout: 6_000 });
    client?.dictation.stop();
    expect((await settled()).result).toEqual({ kind: "text", text: "from the clip", confirmed: true });
  });

  it("sends the chunks and the stop when the End User stopped before the acceptance came", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    let accept: () => void = () => undefined;
    const service = serve(() => new Promise((resolve) => (accept = () => resolve(accepted()))));
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    microphone.emit(3_200 + 50);
    await vi.waitFor(() => expect(service.starts).toHaveLength(1));
    client?.dictation.stop();
    expect(snapshot().state).toBe("transcribing");
    accept();
    await vi.waitFor(() => expect(service.stops).toEqual([{ lastIndex: 1 }]));
    expect(service.chunks.map((chunk) => chunk.index).sort()).toEqual([0, 1]);
    expect(service.clips).toEqual([]);
    service.send({ type: "final", eventID: 1, text: "ok", confirmed: true });
    expect((await settled()).result).toEqual({ kind: "text", text: "ok", confirmed: true });
  });

  it("sends a DELETE when the End User cancels while the start waits for its answer", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(() => new Promise<Response>(() => undefined));
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(service.starts).toHaveLength(1));
    client?.dictation.cancel();
    await vi.waitFor(() => expect(service.deletes).toEqual([service.starts[0]?.dictationID]));
    expect(service.clips).toEqual([]);
    expect(microphone.stoppedTracks).toBe(2);
  });

  it("marks a final text cut at the limit as not confirmed", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(accepted);
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(service.eventReads).toEqual([0]));
    service.send({ type: "limit", eventID: 1 });
    await vi.waitFor(() => expect(service.stops).toEqual([{ lastIndex: 0 }]));
    service.send({ type: "final", eventID: 2, text: "long text", confirmed: false });
    expect((await settled()).result).toEqual({ kind: "text", text: "long text", confirmed: false });
  });

  it("returns the final text with the reset of a limit event given at a spent daily allowance", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const retryAt = "2026-12-22T00:00:00.000Z";
    const service = serve(accepted);
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(service.eventReads).toEqual([0]));
    service.send({ type: "limit", eventID: 1, retryAt });
    service.send({ type: "commit", eventID: 2 });
    service.send({ type: "final", eventID: 3, text: "short text", confirmed: false });
    expect((await settled()).result).toEqual({ kind: "text", text: "short text", confirmed: false, retryAt });
  });

  it("fails as a protocol error on an event whose SSE id is not its ID, and frees the dictation", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(accepted);
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(service.eventReads).toEqual([0]));
    service.send({ type: "partial", eventID: 1, offset: 0, text: "Hello" });
    await vi.waitFor(() => expect(snapshot().partialText).toBe("Hello"));
    service.sendRaw(sseFrame("9", JSON.stringify({ type: "partial", eventID: 2, offset: 0, text: "x" })));
    expect((await settled()).result).toEqual({ kind: "text", text: "Hello", confirmed: false, reason: "protocolError" });
    await vi.waitFor(() => expect(service.deletes).toHaveLength(1));
  });

  it("skips an event of an unknown type and fails on a known event that does not parse", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(accepted);
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(service.eventReads).toEqual([0]));
    service.sendRaw(sseFrame("1", JSON.stringify({ type: "newKind", eventID: 1 })));
    service.send({ type: "partial", eventID: 2, offset: 0, text: "Hi" });
    await vi.waitFor(() => expect(snapshot().partialText).toBe("Hi"));
    service.sendRaw(sseFrame("3", JSON.stringify({ type: "partial", eventID: 3, offset: -1, text: "x" })));
    expect((await settled()).result).toEqual({ kind: "text", text: "Hi", confirmed: false, reason: "protocolError" });
  });

  it("fails with the partial text when the stop is refused", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const service = serve(accepted);
    service.stopAnswer = () => Response.json({ error: "dictationEnded" }, { status: 409 });
    await client?.dictation.start({ language: "en", roomBytes: 4_096 });
    await vi.waitFor(() => expect(snapshot().partialText).toBe(""));
    client?.dictation.stop();
    expect((await settled()).result).toEqual({ kind: "text", text: "", confirmed: false, reason: "dictationEnded" });
  });
});
