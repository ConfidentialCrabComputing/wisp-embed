import { vi } from "vitest";

export interface FakeMicrophoneOptions {
  bytes: Uint8Array;
  mimeTypes?: string[];
  durationMs?: number;
  stopDelayMs?: number;
  level?: number;
  grant?: () => Promise<void>;
  failRecorder?: boolean;
  failWorklet?: boolean;
  holdWorklet?: Promise<void>;
  flushLost?: boolean;
  suspended?: boolean;
}

export interface FakeMicrophone {
  requests: number;
  stoppedTracks: number;
  closedContexts: number;
  recorders: number;
  worklets: number;
  moduleLoads: number;
  emit: (samples: number) => void;
  set: (options: Partial<FakeMicrophoneOptions>) => void;
  uninstall: () => void;
}

/*
 * Replaces navigator.mediaDevices.getUserMedia, MediaRecorder and
 * AudioContext with fakes that record nothing: the recorder hands back the
 * given clip bytes when it stops, and the clock read by performance.now()
 * moves forward by durationMs between the recorder's start and stop events,
 * so a two-minute clip takes no real time. stopDelayMs delays the stop
 * event by that much clock time without delaying the test. The AudioWorklet
 * runs at 16 kHz and emit() hands its nodes that many samples of a tone;
 * its module loads once holdWorklet resolves, and it never confirms a flush
 * with flushLost.
 * A stream clone counts its stopped tracks with the stream's own.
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
    worklets: 0,
    moduleLoads: 0,
    emit: (samples) => {
      const tone = Float32Array.from({ length: samples }, (_, index) => 0.5 * Math.sin(index / 5));
      for (const node of nodes) {
        node.port.onmessage?.({ data: [[tone]] });
      }
    },
    set: (changes) => {
      options = { ...options, ...changes };
    },
    uninstall: () => {
      now.mockRestore();
      vi.unstubAllGlobals();
    },
  };
  type WorkletPort = { onmessage?: (event: { data: Float32Array[][] | "flushed" }) => void; postMessage: () => void };
  const nodes: { port: WorkletPort }[] = [];
  const stream = (): { getTracks: () => { stop: () => void }[]; clone: () => unknown } => {
    let stopped = false;
    const track = {
      stop: () => {
        if (!stopped) {
          stopped = true;
          state.stoppedTracks += 1;
        }
      },
    };
    return { getTracks: () => [track], clone: stream };
  };
  class FakeWorkletNode {
    port: WorkletPort = {
      postMessage: () => {
        if (!options.flushLost) {
          queueMicrotask(() => this.port.onmessage?.({ data: "flushed" }));
        }
      },
    };
    constructor() {
      state.worklets += 1;
      nodes.push(this);
    }
  }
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
  class FakeAudioContext extends EventTarget {
    sampleRate = 16_000;
    get state(): string {
      if (options.suspended) {
        return "suspended";
      }
      return "running";
    }
    resume(): Promise<void> {
      return Promise.resolve();
    }
    audioWorklet = {
      addModule: async () => {
        state.moduleLoads += 1;
        await options.holdWorklet;
        if (options.failWorklet) {
          throw new DOMException("blocked", "SecurityError");
        }
      },
    };
    createAnalyser() {
      return { fftSize: 32, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(options.level ?? 0) };
    }
    createMediaStreamSource() {
      return { connect: () => undefined, disconnect: () => undefined };
    }
    close(): Promise<void> {
      state.closedContexts += 1;
      return Promise.resolve();
    }
  }
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:worklet", revokeObjectURL: () => undefined }));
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
