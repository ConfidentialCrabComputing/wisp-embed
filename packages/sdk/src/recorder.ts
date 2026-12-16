import type { ClipMediaType } from "@usewisp/embed-protocol/dictation";

export interface Clip {
  blob: Blob;
  mediaType: ClipMediaType;
  durationMs: number;
}

export interface RecordingFormat {
  mimeType: string;
  mediaType: ClipMediaType;
}

export interface Recording {
  level: () => number;
  stopped: Promise<Clip>;
  stop: () => void;
  release: () => void;
}

const formats: RecordingFormat[] = [
  { mimeType: "audio/webm;codecs=opus", mediaType: "audio/webm" },
  { mimeType: "audio/mp4", mediaType: "audio/mp4" },
];

const levelGain = 4;

export function recordingFormat(): RecordingFormat | undefined {
  if (typeof MediaRecorder === "undefined" || typeof navigator === "undefined" || !navigator.mediaDevices) {
    return undefined;
  }
  return formats.find((format) => MediaRecorder.isTypeSupported(format.mimeType));
}

export function requestMicrophone(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ audio: true });
}

function rootMeanSquare(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) {
    sum += sample * sample;
  }
  return Math.sqrt(sum / Math.max(1, samples.length));
}

export function inputLevel(samples: Float32Array): number {
  return Math.min(1, rootMeanSquare(samples) * levelGain);
}

/*
 * Records one clip from a granted stream: MediaRecorder in the chosen
 * format, an AnalyserNode for the input level, and the clip's duration from
 * the recorder's own start and stop events. stopped resolves with the whole
 * clip once the recorder stops; release() stops the tracks and closes the
 * AudioContext, and drops the chunks of a recording not stopped yet. A setup
 * that throws stops the tracks and closes the AudioContext before throwing.
 */
export function startRecording(stream: MediaStream, format: RecordingFormat): Recording {
  let audio: AudioContext | undefined;
  try {
    return recordWith(stream, format, (created) => {
      audio = created;
    });
  } catch (error) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    void audio?.close().catch(() => undefined);
    throw error;
  }
}

function recordWith(stream: MediaStream, format: RecordingFormat, created: (audio: AudioContext) => void): Recording {
  const audio = new AudioContext();
  created(audio);
  const recorder = new MediaRecorder(stream, { mimeType: format.mimeType });
  const analyser = audio.createAnalyser();
  audio.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const chunks: Blob[] = [];
  let startedAt = performance.now();
  let released = false;
  recorder.addEventListener("start", () => {
    startedAt = performance.now();
  });
  recorder.addEventListener("dataavailable", (event) => {
    if (!released && event.data.size > 0) {
      chunks.push(event.data);
    }
  });
  const release = () => {
    released = true;
    for (const track of stream.getTracks()) {
      track.stop();
    }
    void audio.close().catch(() => undefined);
  };
  const stopped = new Promise<Clip>((resolve) => {
    recorder.addEventListener("stop", () => {
      const durationMs = performance.now() - startedAt;
      const blob = new Blob(chunks, { type: format.mediaType });
      release();
      resolve({ blob, mediaType: format.mediaType, durationMs });
    });
  });
  recorder.start();
  return {
    level: () => {
      analyser.getFloatTimeDomainData(samples);
      return inputLevel(samples);
    },
    stopped,
    stop: () => {
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
    },
    release: () => {
      chunks.length = 0;
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
      release();
    },
  };
}
