import { autoStopMs } from "@usewisp/embed-protocol/dictation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistantClient } from "../src/client.js";
import type { AssistantClient } from "../src/client.js";
import type { DictationSnapshot } from "../src/dictation.js";
import { installFakeMicrophone } from "./helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "./helpers/fakeMicrophone.js";
import { sealedFetch } from "./helpers/sealedFetch.js";

const webm = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...Array.from({ length: 4_096 }, (_, index) => (index * 7) % 256)]);
const mp4 = Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, ...Array.from({ length: 4_096 }, (_, index) => (index * 11) % 256)]);
const getSessionToken = async () => ({ token: "wst_test", expiresIn: 900 });
const capabilities = (dictation: boolean) => ({ maxMessageBytes: 16_384, images: { readable: false, mediaTypes: [], maxImageBytes: 0, maxImagesPerMessage: 0 }, dictation });

interface Received {
  path: string;
  contentType: string;
  bytes: Uint8Array;
}

let client: AssistantClient | undefined;
let microphone: FakeMicrophone | undefined;

afterEach(() => {
  client?.close();
  client = undefined;
  microphone?.uninstall();
  microphone = undefined;
  vi.useRealTimers();
});

function serve(dictation: boolean, answer: () => Response | Promise<Response>): { received: Received[] } {
  const received: Received[] = [];
  const inner: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/capabilities")) {
      return Response.json(capabilities(dictation));
    }
    received.push({ path, contentType: new Headers(init?.headers).get("content-type") ?? "", bytes: new Uint8Array(await new Response(init?.body).arrayBuffer()) });
    return answer();
  };
  client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, fetch: sealedFetch(inner), verification: "off" });
  return { received };
}

function watch(): DictationSnapshot[] {
  const seen: DictationSnapshot[] = [];
  client?.dictation.subscribe(() => {
    const snapshot = client?.dictation.getSnapshot();
    if (snapshot) {
      seen.push(snapshot);
    }
  });
  return seen;
}

async function settled(): Promise<DictationSnapshot> {
  await vi.waitFor(() => expect(client?.dictation.getSnapshot().state).toBe("idle"));
  return client?.dictation.getSnapshot() ?? { state: "idle", level: 0 };
}

async function recordAndStop(): Promise<DictationSnapshot> {
  await client?.dictation.start();
  await vi.waitFor(() => expect(client?.dictation.getSnapshot().state).toBe("recording"));
  client?.dictation.stop();
  await vi.waitFor(() => expect(client?.dictation.getSnapshot().state).not.toBe("recording"));
  return settled();
}

describe("dictation in the SDK", () => {
  it("records, sends the clip's bytes unchanged and returns the text, through starting, recording, transcribing and idle", async () => {
    microphone = installFakeMicrophone({ bytes: webm, level: 0.2 });
    const { received } = serve(true, () => Response.json({ text: "Create a payment link." }));
    const seen = watch();
    await client?.dictation.start();
    await vi.waitFor(() => expect(seen.some((snapshot) => snapshot.state === "recording" && snapshot.level > 0)).toBe(true));
    client?.dictation.stop();
    expect((await settled()).result).toEqual({ kind: "text", text: "Create a payment link.", confirmed: true });
    expect([...new Set(seen.map((snapshot) => snapshot.state))]).toEqual(["starting", "recording", "transcribing", "idle"]);
    expect(seen.filter((snapshot) => snapshot.state !== "idle").every((snapshot) => snapshot.result === undefined)).toBe(true);
    expect(received).toEqual([{ path: "/v1/assistants/a/dictations", contentType: "audio/webm", bytes: webm }]);
    expect([microphone.stoppedTracks, microphone.closedContexts]).toEqual([1, 1]);
  });

  it("records MP4 where WebM is not supported", async () => {
    microphone = installFakeMicrophone({ bytes: mp4, mimeTypes: ["audio/mp4"] });
    const { received } = serve(true, () => Response.json({ text: "ok" }));
    expect((await recordAndStop()).result).toEqual({ kind: "text", text: "ok", confirmed: true });
    expect(received.map((request) => [request.contentType, request.bytes.length])).toEqual([["audio/mp4", mp4.length]]);
  });

  it("refuses an Assistant with dictation off, and a browser without a recording format, before asking for the microphone", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    serve(false, () => Response.json({ text: "never" }));
    await client?.dictation.start();
    expect((await settled()).result).toEqual({ kind: "refused", reason: "dictationOff" });
    client?.close();
    microphone.set({ mimeTypes: [] });
    serve(true, () => Response.json({ text: "never" }));
    await client?.dictation.start();
    expect((await settled()).result).toEqual({ kind: "refused", reason: "unsupported" });
    expect(microphone.requests).toBe(0);
  });

  it("refuses a clip under half a second or over two minutes, a delayed stop event included, without sending it", async () => {
    microphone = installFakeMicrophone({ bytes: webm, durationMs: 400 });
    const { received } = serve(true, () => Response.json({ text: "never" }));
    expect((await recordAndStop()).result).toEqual({ kind: "refused", reason: "clipTooShort" });
    microphone.set({ durationMs: 121_000 });
    expect((await recordAndStop()).result).toEqual({ kind: "refused", reason: "clipTooLong" });
    microphone.set({ durationMs: 119_000, stopDelayMs: 1_500 });
    expect((await recordAndStop()).result).toEqual({ kind: "refused", reason: "clipTooLong" });
    expect(received).toEqual([]);
  });

  it("stops by itself at 119 seconds and sends that clip", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    microphone = installFakeMicrophone({ bytes: webm, durationMs: autoStopMs });
    const { received } = serve(true, () => Response.json({ text: "long" }));
    await client?.dictation.start();
    await vi.waitFor(() => expect(client?.dictation.getSnapshot().state).toBe("recording"));
    await vi.advanceTimersByTimeAsync(autoStopMs);
    vi.useRealTimers();
    expect((await settled()).result).toEqual({ kind: "text", text: "long", confirmed: true });
    expect(received).toHaveLength(1);
  });

  it("gives busy a retry time from Retry-After in seconds or as an HTTP date, and other refusals their code", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const date = new Date(Date.now() + 60_000);
    date.setMilliseconds(0);
    const answers = [
      () => Response.json({ error: "busy" }, { status: 503, headers: { "retry-after": "7" } }),
      () => Response.json({ error: "busy" }, { status: 503, headers: { "retry-after": date.toUTCString() } }),
      () => Response.json({ error: "dictationInProgress" }, { status: 409 }),
      () => Response.json({ error: "organizationNotLinked" }, { status: 403 }),
      () => Response.json({ error: "organizationUnavailable" }, { status: 503 }),
      () => Response.json({ error: "somethingElse" }, { status: 500 }),
    ];
    serve(true, () => (answers.shift() ?? (() => Response.json({})))());
    const before = Date.now();
    const first = (await recordAndStop()).result;
    expect(first?.kind === "refused" && first.reason).toBe("busy");
    const retryAt = Date.parse((first?.kind === "refused" && first.retryAt) || "");
    expect(retryAt - before).toBeGreaterThanOrEqual(6_000);
    expect(retryAt - before).toBeLessThanOrEqual(9_000);
    const second = (await recordAndStop()).result;
    expect(second?.kind === "refused" && second.reason).toBe("busy");
    expect(Math.abs(Date.parse((second?.kind === "refused" && second.retryAt) || "") - date.getTime())).toBeLessThan(1_000);
    expect((await recordAndStop()).result).toEqual({ kind: "refused", reason: "dictationInProgress" });
    expect((await recordAndStop()).result).toEqual({ kind: "refused", reason: "organizationNotLinked" });
    expect((await recordAndStop()).result).toEqual({ kind: "refused", reason: "organizationUnavailable" });
    expect((await recordAndStop()).result).toEqual({ kind: "refused", reason: "failed" });
  });

  it("releases the microphone and ignores late grants and answers on cancel and close", async () => {
    let grant: () => void = () => undefined;
    microphone = installFakeMicrophone({ bytes: webm, grant: () => new Promise<void>((resolve) => (grant = resolve)) });
    let answer: (response: Response) => void = () => undefined;
    const { received } = serve(true, () => new Promise<Response>((resolve) => (answer = resolve)));
    const starting = client?.dictation.start();
    await vi.waitFor(() => expect(microphone?.requests).toBe(1));
    client?.dictation.cancel();
    grant();
    await starting;
    expect([client?.dictation.getSnapshot().state, microphone.stoppedTracks, microphone.recorders]).toEqual(["idle", 1, 0]);
    microphone.set({ grant: undefined });
    await client?.dictation.start();
    await vi.waitFor(() => expect(client?.dictation.getSnapshot().state).toBe("recording"));
    client?.dictation.cancel();
    expect([microphone.stoppedTracks, microphone.closedContexts]).toEqual([2, 1]);
    await client?.dictation.start();
    await vi.waitFor(() => expect(client?.dictation.getSnapshot().state).toBe("recording"));
    client?.dictation.stop();
    await vi.waitFor(() => expect(received).toHaveLength(1));
    client?.close();
    answer(Response.json({ text: "too late" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client?.dictation.getSnapshot()).toEqual({ state: "idle", level: 0 });
  });

  it("releases the microphone when the recorder cannot start, and when the client closes while recording", async () => {
    microphone = installFakeMicrophone({ bytes: webm, failRecorder: true });
    serve(true, () => Response.json({ text: "never" }));
    await client?.dictation.start();
    expect((await settled()).result).toEqual({ kind: "refused", reason: "failed" });
    expect([microphone.stoppedTracks, microphone.closedContexts]).toEqual([1, 1]);
    microphone.set({ failRecorder: false });
    await client?.dictation.start();
    await vi.waitFor(() => expect(client?.dictation.getSnapshot().state).toBe("recording"));
    client?.close();
    expect([microphone.stoppedTracks, microphone.closedContexts, client?.dictation.getSnapshot().state]).toEqual([2, 2, "idle"]);
  });

  it("gives a clip past the Assistant's daily allowance its reset, from the body or else from Retry-After", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const retryAt = "2026-12-22T00:00:00.000Z";
    const answers = [
      () => Response.json({ error: "dictationBudgetExhausted", retryAt }, { status: 429, headers: { "retry-after": "60" } }),
      () => Response.json({ error: "dictationBudgetExhausted" }, { status: 429, headers: { "retry-after": "60" } }),
      () => Response.json({ error: "dictationBudgetExhausted" }, { status: 429 }),
      () => Response.json({ error: "dictationExceedsAssistantBudget" }, { status: 409 }),
    ];
    serve(true, () => (answers.shift() ?? (() => Response.json({})))());
    expect((await recordAndStop()).result).toEqual({ kind: "refused", reason: "dictationBudgetExhausted", retryAt });
    const before = Date.now();
    const second = (await recordAndStop()).result;
    expect(second?.kind === "refused" && second.reason).toBe("dictationBudgetExhausted");
    expect(Date.parse((second?.kind === "refused" && second.retryAt) || "") - before).toBeGreaterThanOrEqual(59_000);
    expect((await recordAndStop()).result).toStrictEqual({ kind: "refused", reason: "dictationBudgetExhausted" });
    expect((await recordAndStop()).result).toEqual({ kind: "refused", reason: "dictationExceedsAssistantBudget" });
  });

  it("keeps busy without a retry time when Retry-After is unusable", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    serve(true, () => Response.json({ error: "busy" }, { status: 503, headers: { "retry-after": "99999999999999999999" } }));
    expect((await recordAndStop()).result).toEqual({ kind: "refused", reason: "busy" });
  });

  it("keeps recording, stopping and releasing the microphone when a subscriber throws", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    serve(true, () => Response.json({ text: "still works" }));
    client?.dictation.subscribe(() => {
      throw new Error("a broken subscriber");
    });
    expect((await recordAndStop()).result).toEqual({ kind: "text", text: "still works", confirmed: true });
    expect(microphone.stoppedTracks).toBe(1);
  });

  it("sends nothing when a subscriber cancels as transcription starts", async () => {
    microphone = installFakeMicrophone({ bytes: webm });
    const { received } = serve(true, () => Response.json({ text: "never" }));
    client?.dictation.subscribe(() => {
      if (client?.dictation.getSnapshot().state === "transcribing") {
        client.dictation.cancel();
      }
    });
    await client?.dictation.start();
    await vi.waitFor(() => expect(client?.dictation.getSnapshot().state).toBe("recording"));
    client?.dictation.stop();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect([client?.dictation.getSnapshot(), received]).toEqual([{ state: "idle", level: 0 }, []]);
  });

  it("reports a denied microphone", async () => {
    microphone = installFakeMicrophone({ bytes: webm, grant: () => Promise.reject(new Error("denied")) });
    serve(true, () => Response.json({ text: "never" }));
    await client?.dictation.start();
    expect((await settled()).result).toEqual({ kind: "refused", reason: "microphoneDenied" });
  });
});
