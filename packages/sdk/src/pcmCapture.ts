import { chunkBytes, chunkMs } from "@usewisp/embed-protocol/realtimeDictation";
import { createChunker, createResampler, downmix } from "./pcm.js";
import { inputLevel } from "./recorder.js";

export interface PcmCapture {
  level: () => number;
  finish: () => Promise<boolean>;
  release: () => void;
}

const processorName = "wisp-embed-pcm-tap";
const framesPerMessage = 2_048;
const flushWaitMs = 500;
const resumeWaitMs = 1_000;

const processorSource = `
class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blocks = [];
    this.frames = 0;
    this.port.onmessage = () => {
      this.port.postMessage(this.blocks);
      this.port.postMessage("flushed");
      this.blocks = [];
      this.frames = 0;
    };
  }
  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0) {
      this.blocks.push(input.map((channel) => channel.slice()));
      this.frames += input[0].length;
    }
    if (this.frames >= ${framesPerMessage}) {
      this.port.postMessage(this.blocks);
      this.blocks = [];
      this.frames = 0;
    }
    return true;
  }
}
registerProcessor("${processorName}", PcmTap);
`;

export function pcmCaptureSupported(): boolean {
  return typeof AudioContext !== "undefined" && typeof AudioWorkletNode !== "undefined";
}

/*
 * Captures a granted stream as 200 ms chunks of 16 kHz PCM16 through an
 * AudioWorklet, whose module is loaded from a Blob URL. Each chunk comes
 * with the time its audio ended, counted from the start of capture by its
 * position in the audio, not by when the page got it. finish() disconnects
 * the microphone, takes every frame the worklet still holds, and hands over
 * the last chunk padded with silence, or one chunk of silence when nothing
 * was captured. It resolves with true when the worklet confirmed that it
 * handed over every frame within 500 ms and the AudioContext never stopped
 * running during capture, and with false otherwise; frames that come later
 * are dropped. release() drops everything. Both stop the stream's tracks and
 * close the AudioContext. A setup that fails, an
 * AudioContext that does not run within a second included, closes the
 * AudioContext and leaves the tracks to the caller. An abort of the signal during setup closes the
 * AudioContext at once, and the setup then fails.
 */
export async function startPcmCapture(stream: MediaStream, onChunk: (bytes: Uint8Array, capturedAt: number) => void, signal?: AbortSignal): Promise<PcmCapture> {
  signal?.throwIfAborted();
  const audio = new AudioContext();
  let closing: Promise<void> | undefined;
  const closeAudio = () => {
    closing ??= audio.close().catch(() => undefined);
  };
  signal?.addEventListener("abort", closeAudio, { once: true });
  let moduleURL: string | undefined;
  let node: AudioWorkletNode;
  let source: MediaStreamAudioSourceNode;
  try {
    await Promise.race([audio.resume(), new Promise((resolve) => setTimeout(resolve, resumeWaitMs))]);
    signal?.throwIfAborted();
    if (audio.state !== "running") {
      throw new DOMException("The AudioContext did not start", "InvalidStateError");
    }
    moduleURL = URL.createObjectURL(new Blob([processorSource], { type: "text/javascript" }));
    await audio.audioWorklet.addModule(moduleURL);
    signal?.throwIfAborted();
    node = new AudioWorkletNode(audio, processorName, { numberOfOutputs: 0 });
    source = audio.createMediaStreamSource(stream);
  } catch (error) {
    closeAudio();
    throw error;
  } finally {
    signal?.removeEventListener("abort", closeAudio);
    if (moduleURL !== undefined) {
      URL.revokeObjectURL(moduleURL);
    }
  }
  const startedAt = Date.now();
  const resample = createResampler(audio.sampleRate);
  const chunker = createChunker();
  let ended = false;
  let interrupted = false;
  let level = 0;
  let chunks = 0;
  let flushed: (() => void) | undefined;
  let finishing: Promise<boolean> | undefined;
  const emit = (bytes: Uint8Array) => {
    chunks += 1;
    onChunk(bytes, startedAt + chunks * chunkMs);
  };
  const noteInterruption = () => {
    if (audio.state !== "running") {
      interrupted = true;
    }
  };
  const end = () => {
    ended = true;
    flushed = undefined;
    audio.removeEventListener("statechange", noteInterruption);
    source.disconnect();
    for (const track of stream.getTracks()) {
      track.stop();
    }
    void audio.close().catch(() => undefined);
  };
  node.port.onmessage = (event: MessageEvent<Float32Array[][] | "flushed">) => {
    if (ended) {
      return;
    }
    if (event.data === "flushed") {
      flushed?.();
      return;
    }
    for (const block of event.data) {
      const mono = downmix(block);
      level = inputLevel(mono);
      for (const chunk of chunker.push(resample(mono))) {
        emit(chunk);
      }
    }
  };
  const finish = async (): Promise<boolean> => {
    if (ended) {
      return false;
    }
    source.disconnect();
    const complete = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), flushWaitMs);
      flushed = () => {
        clearTimeout(timer);
        resolve(true);
      };
      node.port.postMessage("flush");
    });
    if (ended) {
      return false;
    }
    end();
    const last = chunker.finish();
    if (last) {
      emit(last);
    } else if (chunks === 0) {
      emit(new Uint8Array(chunkBytes));
    }
    return complete && !interrupted;
  };
  audio.addEventListener("statechange", noteInterruption);
  source.connect(node);
  return {
    level: () => level,
    finish: () => {
      finishing ??= finish();
      return finishing;
    },
    release: () => {
      if (!ended) {
        end();
      }
    },
  };
}
