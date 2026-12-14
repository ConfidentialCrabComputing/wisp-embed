import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const pcmSampleRate = 16000;

export const pcmBytesPerSecond = pcmSampleRate * 2;

const maxDecodedBytes = 64 * 1024 * 1024;

const run = promisify(execFile);

export function decodeArguments(file: string): string[] {
  return ["-nostdin", "-v", "error", "-i", file, "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "1", "-ar", String(pcmSampleRate), "-"];
}

export async function decodeToPcm(file: string, ffmpeg = "ffmpeg"): Promise<Buffer> {
  const { stdout } = await run(ffmpeg, decodeArguments(file), { encoding: "buffer", maxBuffer: maxDecodedBytes });
  if (stdout.length === 0 || stdout.length % 2 !== 0) {
    throw new Error(`ffmpeg decoded ${stdout.length} bytes from ${file}`);
  }
  return stdout;
}

export function chunkBytes(chunkMs: number): number {
  const bytes = (pcmBytesPerSecond * chunkMs) / 1000;
  if (!Number.isInteger(bytes / 2) || bytes <= 0) {
    throw new Error(`A chunk of ${chunkMs} ms is not a whole number of 16 kHz samples`);
  }
  return bytes;
}

export function pcmChunks(pcm: Buffer, chunkMs: number): Buffer[] {
  const size = chunkBytes(chunkMs);
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < pcm.length; offset += size) {
    chunks.push(pcm.subarray(offset, offset + size));
  }
  return chunks;
}

export interface Clock {
  now: () => number;
  sleep: (milliseconds: number) => Promise<void>;
}

export interface PacingStats {
  maxLagMs: number;
}

/*
 * Yields the chunks at the pace a microphone would produce them: chunk n is
 * released n chunk durations after the first, on an absolute schedule, so
 * the caller's send time never drifts it. After the last chunk it waits
 * until the audio's real end, by its sample count, so a final commit lands
 * when the speaker would stop. stats.maxLagMs keeps the worst release delay.
 */
export async function* pacedChunks(chunks: Buffer[], chunkMs: number, clock: Clock, stats: PacingStats = { maxLagMs: 0 }): AsyncGenerator<Buffer> {
  const startedAt = clock.now();
  for (const [index, chunk] of chunks.entries()) {
    const due = startedAt + index * chunkMs;
    await clock.sleep(Math.max(0, due - clock.now()));
    stats.maxLagMs = Math.max(stats.maxLagMs, clock.now() - due);
    yield chunk;
  }
  const bytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  await clock.sleep(Math.max(0, startedAt + (bytes / pcmBytesPerSecond) * 1000 - clock.now()));
}
