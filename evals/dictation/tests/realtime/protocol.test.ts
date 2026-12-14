import { describe, expect, it } from "vitest";
import { pacedChunks, pcmChunks } from "../../src/realtime/pcm.js";
import { RealtimeError, runSession } from "../../src/realtime/protocol.js";
import { fakeSocket, instantClock } from "./helpers/fakeRealtime.js";
import type { Behaviour } from "./helpers/fakeRealtime.js";

const pcm = Buffer.alloc(32000);

function audio() {
  return pacedChunks(pcmChunks(pcm, 250), 250, instantClock);
}

async function failure(behaviour: Behaviour, timeoutMs = 2000): Promise<RealtimeError> {
  const socket = fakeSocket("hello", behaviour);
  const error = await runSession(socket, audio(), { model: "voxtral", timeoutMs, now: instantClock.now }).catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(RealtimeError);
  expect(socket.closedByClient).toBe(true);
  return error as RealtimeError;
}

describe("runSession", () => {
  it("names the model, commits to start, streams every chunk, commits final and returns the done text", async () => {
    const socket = fakeSocket("Create a payment link.");
    const deltas: string[] = [];
    const result = await runSession(socket, audio(), { model: "voxtral", timeoutMs: 2000, now: instantClock.now, onDelta: (delta) => deltas.push(delta) });
    expect(socket.sent.map((event) => event.type)).toEqual(["session.update", "input_audio_buffer.commit", ...Array(4).fill("input_audio_buffer.append"), "input_audio_buffer.commit"]);
    expect(socket.sent[0]?.model).toBe("voxtral");
    expect(socket.sent[1]?.final).toBeUndefined();
    expect(socket.sent.at(-1)?.final).toBe(true);
    expect(Buffer.from(socket.sent[2]?.audio ?? "", "base64")).toHaveLength(8000);
    expect(result.text).toBe("Create a payment link.");
    expect(result.deltas).toBe(4);
    expect(deltas.join("")).toBe(" Create a payment link.");
    expect(result.usage).toEqual({ promptTokens: 39, completionTokens: 50 });
    expect(result.sessionID).toMatch(/^sess-/);
    expect(result.firstDeltaMs).not.toBeNull();
    expect(socket.closedByClient).toBe(true);
  });

  it("measures the connection from the given invocation time", async () => {
    const socket = fakeSocket();
    const result = await runSession(socket, audio(), { model: "voxtral", timeoutMs: 2000, now: instantClock.now, startedAt: instantClock.now() - 500 });
    expect(result.connectMs).toBeGreaterThanOrEqual(500);
  });

  it("reports an error event as upstreamError with its session ID, and stops the audio", async () => {
    const error = await failure("errorEvent");
    expect(error.kind).toBe("upstreamError");
    expect(error.sessionID).toMatch(/^sess-/);
    expect(error.message).toContain("invalid_event");
  });

  it("fails at once even when the audio source is waiting for its next chunk", async () => {
    async function* stalled() {
      yield Buffer.alloc(8000);
      await new Promise(() => undefined);
    }
    const socket = fakeSocket("hello", "closeEarly");
    const error = await runSession(socket, stalled(), { model: "voxtral", timeoutMs: 2000, now: instantClock.now }).catch((thrown: unknown) => thrown);
    expect((error as RealtimeError).kind).toBe("upstreamClosed");
  });

  it("reports an error event with a nested code, or with no code, as upstreamError", async () => {
    for (const event of [{ type: "error", error: { code: "rate_limit", message: "slow down" } }, { type: "error" }]) {
      const socket = fakeSocket("hello", "silent");
      const running = runSession(socket, audio(), { model: "voxtral", timeoutMs: 2000, now: instantClock.now }).catch((thrown: unknown) => thrown);
      await new Promise((resolve) => setTimeout(resolve, 5));
      socket.emit(event);
      expect(((await running) as RealtimeError).kind).toBe("upstreamError");
    }
  });

  it("refuses a done that arrives before the final commit, even if the server then closes", async () => {
    async function* stalled() {
      yield Buffer.alloc(8000);
      await new Promise(() => undefined);
    }
    const socket = fakeSocket("hello", "silent");
    const running = runSession(socket, stalled(), { model: "voxtral", timeoutMs: 2000, now: instantClock.now }).catch((thrown: unknown) => thrown);
    await new Promise((resolve) => setTimeout(resolve, 5));
    socket.emit({ type: "transcription.done", text: "early" });
    socket.serverClose(1000);
    const error = (await running) as RealtimeError;
    expect(error.kind).toBe("upstreamError");
    expect(error.message).toContain("before the final commit");
  });

  it("reports a close before done as upstreamClosed", async () => {
    expect((await failure("closeEarly")).kind).toBe("upstreamClosed");
  });

  it("reports a non-JSON event as malformedEvent", async () => {
    expect((await failure("malformed")).kind).toBe("malformedEvent");
  });

  it("reports a socket error as network unless classified otherwise", async () => {
    expect((await failure("socketError")).kind).toBe("network");
    const socket = fakeSocket("hello", "socketError");
    const error = await runSession(socket, audio(), { model: "voxtral", timeoutMs: 2000, now: instantClock.now, classifyError: () => "verification" }).catch((thrown: unknown) => thrown);
    expect((error as RealtimeError).kind).toBe("verification");
  });

  it("times out when done never comes and closes the socket", async () => {
    const error = await failure("silent", 50);
    expect(error.kind).toBe("timeout");
  });

  it("rejects a delta event without its text as malformedEvent", async () => {
    const socket = fakeSocket("hello", "silent");
    const running = runSession(socket, audio(), { model: "voxtral", timeoutMs: 2000, now: instantClock.now }).catch((thrown: unknown) => thrown);
    await new Promise((resolve) => setTimeout(resolve, 5));
    socket.emit({ type: "transcription.delta" });
    expect(((await running) as RealtimeError).kind).toBe("malformedEvent");
  });

  it("ignores events it does not know and accepts a done without usage", async () => {
    const socket = fakeSocket("hello", "silent");
    const running = runSession(socket, audio(), { model: "voxtral", timeoutMs: 2000, now: instantClock.now });
    await new Promise((resolve) => setTimeout(resolve, 5));
    socket.emit({ type: "session.updated" });
    socket.emit({ type: "transcription.done", text: "hello" });
    const result = await running;
    expect(result.usage).toBeNull();
    expect(result.firstDeltaMs).toBeNull();
  });
});
