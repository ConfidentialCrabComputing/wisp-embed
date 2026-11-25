import { vi } from "vitest";

export interface FakeMicrophoneOptions {
  bytes: Uint8Array;
  mimeTypes?: string[];
  durationMs?: number;
  stopDelayMs?: number;
  level?: number;
  grant?: () => Promise<void>;
  failRecorder?: boolean;
}

export interface FakeMicrophone {
  requests: number;
  stoppedTracks: number;
  closedContexts: number;
  recorders: number;
  set: (options: Partial<FakeMicrophoneOptions>) => void;
  uninstall: () => void;
}

/*
 * Replaces navigator.mediaDevices.getUserMedia, MediaRecorder and
 * AudioContext with fakes that record nothing: the recorder hands back the
 * given clip bytes when it stops, and the clock read by performance.now()
 * moves forward by durationMs between the recorder's start and stop events,
 * so a two-minute clip takes no real time. stopDelayMs delays the stop
 * event by that much clock time without delaying the test.
 */
export function installFakeMicrophone(initial: FakeMicrophoneOptions): FakeMicrophone {
  const given = Object.fromEntries(Object.entries(initial).filter(([, value]) => value !== undefined));
  let options: FakeMicrophoneOptions = { mimeTypes: ["audio/webm;codecs=opus", "audio/mp4"], durationMs: 3_000, stopDelayMs: 0, level: 0.3, bytes: initial.bytes, ...given };
  const realNow = performance.now.bind(performance);
  let offset = 0;
  const now = vi.spyOn(performance, "now").mockImplementation(() => realNow() + offset);
  const state: FakeMicrophone = {
    requests: 0,
    stoppedTracks: 0,
    closedContexts: 0,
    recorders: 0,
    set: (changes) => {
      options = { ...options, ...changes };
    },
    uninstall: () => {
      now.mockRestore();
      vi.unstubAllGlobals();
    },
  };
  const stream = () => ({ getTracks: () => [{ stop: () => (state.stoppedTracks += 1) }] });
  class FakeRecorder extends EventTarget {
    state: "inactive" | "recording" = "inactive";
    static isTypeSupported(mimeType: string): boolean {
      return (options.mimeTypes ?? []).includes(mimeType);
    }
    constructor(_stream: unknown, _settings: unknown) {
      super();
      if (options.failRecorder) {
        throw new DOMException("not supported", "NotSupportedError");
      }
      state.recorders += 1;
    }
    start(): void {
      this.state = "recording";
      queueMicrotask(() => this.dispatchEvent(new Event("start")));
    }
    stop(): void {
      if (this.state === "inactive") {
        return;
      }
      this.state = "inactive";
      offset += (options.durationMs ?? 0) + (options.stopDelayMs ?? 0);
      const data = new Event("dataavailable") as Event & { data: Blob };
      data.data = new Blob([new Uint8Array(options.bytes)]);
      setTimeout(() => {
        this.dispatchEvent(data);
        this.dispatchEvent(new Event("stop"));
      }, 0);
    }
  }
  class FakeAudioContext {
    createAnalyser() {
      return { fftSize: 32, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(options.level ?? 0) };
    }
    createMediaStreamSource() {
      return { connect: () => undefined };
    }
    close(): Promise<void> {
      state.closedContexts += 1;
      return Promise.resolve();
    }
  }
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => {
        state.requests += 1;
        await options.grant?.();
        return stream();
      },
    },
  });
  return state;
}
