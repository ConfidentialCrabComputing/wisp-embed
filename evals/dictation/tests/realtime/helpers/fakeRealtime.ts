import type { RealtimeSocket } from "../../../src/realtime/protocol.js";
import type { RouterVerification, TinfoilConnection } from "../../../src/realtime/tinfoil.js";

export type Behaviour = "transcribe" | "idleClose" | "silent" | "errorEvent" | "closeEarly" | "malformed" | "socketError" | "doneWithoutFinal";

export interface FakeSocket extends RealtimeSocket {
  sent: { type: string; final?: boolean; model?: string; audio?: string }[];
  closedByClient: boolean;
  emit: (event: unknown) => void;
  serverClose: (code: number) => void;
}

export function fakeSocket(text = "Create a payment link.", behaviour: Behaviour = "transcribe"): FakeSocket {
  const messageListeners: ((text: string) => void)[] = [];
  const closeListeners: ((code: number, reason: string) => void)[] = [];
  const errorListeners: ((error: Error) => void)[] = [];
  let closed = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const later = (action: () => void) => setTimeout(action, 0);
  const socket: FakeSocket = {
    sent: [],
    closedByClient: false,
    emit: (event) => {
      let raw = JSON.stringify(event);
      if (typeof event === "string") {
        raw = event;
      }
      for (const listener of messageListeners) {
        listener(raw);
      }
    },
    serverClose: (code) => {
      if (closed) {
        return;
      }
      closed = true;
      for (const listener of closeListeners) {
        listener(code, "");
      }
    },
    send: (raw) => {
      const event = JSON.parse(raw) as FakeSocket["sent"][number];
      socket.sent.push(event);
      if (event.type === "input_audio_buffer.commit" && !event.final) {
        if (behaviour === "errorEvent") {
          later(() => socket.emit({ type: "error", error: "boom", code: "invalid_event" }));
        }
        if (behaviour === "closeEarly") {
          later(() => socket.serverClose(1011));
        }
        if (behaviour === "malformed") {
          later(() => socket.emit("not json"));
        }
        if (behaviour === "socketError") {
          later(() => {
            for (const listener of errorListeners) {
              listener(new Error("pin failed"));
            }
          });
        }
      }
      if (event.type === "input_audio_buffer.append" && behaviour === "idleClose") {
        clearTimeout(idle);
        idle = setTimeout(() => socket.serverClose(1000), 20);
      }
      if (event.type === "input_audio_buffer.append" && behaviour === "doneWithoutFinal") {
        later(() => socket.emit({ type: "transcription.done", text }));
      }
      if (event.type === "input_audio_buffer.commit" && event.final && (behaviour === "transcribe" || behaviour === "idleClose")) {
        clearTimeout(idle);
        later(() => {
          socket.emit({ type: "transcription.delta", delta: "" });
          for (const word of text.split(" ")) {
            socket.emit({ type: "transcription.delta", delta: ` ${word}` });
          }
          socket.emit({ type: "transcription.done", text: ` ${text}`, usage: { prompt_tokens: 39, completion_tokens: 50 } });
          socket.serverClose(1000);
        });
      }
    },
    onMessage: (listener) => messageListeners.push(listener),
    onClose: (listener) => closeListeners.push(listener),
    onError: (listener) => errorListeners.push(listener),
    close: () => {
      socket.closedByClient = true;
      later(() => socket.serverClose(1000));
    },
  };
  later(() => socket.emit({ type: "session.created", id: `sess-${Math.random().toString(16).slice(2, 10)}` }));
  return socket;
}

export const verification: RouterVerification = {
  host: "router.test",
  steps: [
    { layer: "envelope", status: "passed" },
    { layer: "quote", status: "passed" },
  ],
  configRepo: "tinfoilsh/confidential-model-router",
  codeTag: "v0.0.184",
  codeDigest: "a".repeat(64),
  platform: "sev-snp",
  freshnessExpiresAt: "2026-12-16T00:00:00Z",
  verifiedAt: "2026-12-14T00:00:00Z",
  verifier: "@tinfoilsh/verifier 2.1.0",
};

export function fakeConnection(next: () => FakeSocket, overrides: Partial<TinfoilConnection> = {}): TinfoilConnection & { sockets: FakeSocket[]; closed: boolean } {
  const connection = {
    sockets: [] as FakeSocket[],
    closed: false,
    verification,
    verifyMs: 12,
    open: async () => {
      const socket = next();
      connection.sockets.push(socket);
      return { socket, invokedAt: 0, openedAt: Promise.resolve(1) };
    },
    reverify: async () => verification,
    close: async () => {
      connection.closed = true;
    },
    ...overrides,
  };
  return connection;
}

export const instantClock = { now: () => performance.now(), sleep: async () => undefined };
