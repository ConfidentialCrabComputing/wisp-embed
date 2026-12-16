import { chunkBytes } from "@usewisp/embed-protocol/realtimeDictation";

export const pcmSampleRate = 16_000;

const chunkSamples = chunkBytes / 2;

export function downmix(channels: Float32Array[]): Float32Array {
  const [first] = channels;
  if (!first || channels.length === 1) {
    return first ?? new Float32Array(0);
  }
  const mixed = new Float32Array(first.length);
  for (const channel of channels) {
    for (let index = 0; index < mixed.length; index += 1) {
      mixed[index] = (mixed[index] ?? 0) + (channel[index] ?? 0) / channels.length;
    }
  }
  return mixed;
}

/*
 * Resamples a stream of blocks from inputRate to 16 kHz. Each output sample
 * is the mean of the input it covers, weighted by how much of each input
 * sample falls in it, so a higher input rate is filtered before it is
 * decimated. The state carries over between blocks, so block sizes never
 * change the output.
 */
export function createResampler(inputRate: number): (input: Float32Array) => Float32Array {
  const step = inputRate / pcmSampleRate;
  let filled = 0;
  let sum = 0;
  return (input) => {
    const output: number[] = [];
    for (const sample of input) {
      let left = 1;
      while (left > 1e-9) {
        const taken = Math.min(step - filled, left);
        sum += sample * taken;
        filled += taken;
        left -= taken;
        if (filled >= step - 1e-9) {
          output.push(sum / step);
          sum = 0;
          filled = 0;
        }
      }
    }
    return Float32Array.from(output);
  };
}

function pcm16(sample: number): number {
  const clamped = Math.max(-1, Math.min(1, sample));
  if (clamped < 0) {
    return Math.round(clamped * 0x8000);
  }
  return Math.round(clamped * 0x7fff);
}

/*
 * Cuts 16 kHz samples into chunks of exactly 200 ms of signed 16-bit
 * little-endian PCM. finish() gives the last chunk padded with silence, or
 * nothing when the samples ended on a chunk boundary.
 */
export function createChunker(): { push: (samples: Float32Array) => Uint8Array[]; finish: () => Uint8Array | undefined } {
  let chunk = new DataView(new ArrayBuffer(chunkBytes));
  let count = 0;
  return {
    push: (samples) => {
      const done: Uint8Array[] = [];
      for (const sample of samples) {
        chunk.setInt16(count * 2, pcm16(sample), true);
        count += 1;
        if (count === chunkSamples) {
          done.push(new Uint8Array(chunk.buffer));
          chunk = new DataView(new ArrayBuffer(chunkBytes));
          count = 0;
        }
      }
      return done;
    },
    finish: () => {
      if (count === 0) {
        return undefined;
      }
      count = 0;
      return new Uint8Array(chunk.buffer);
    },
  };
}
