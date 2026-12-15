import type { Clock, PacingStats } from "../realtime/pcm.js";
import { chunkBytes } from "../realtime/pcm.js";

export function paddedChunks(pcm: Buffer, chunkMs: number): Buffer[] {
  const size = chunkBytes(chunkMs);
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < pcm.length; offset += size) {
    const chunk = Buffer.alloc(size);
    pcm.copy(chunk, 0, offset, Math.min(offset + size, pcm.length));
    chunks.push(chunk);
  }
  return chunks;
}

/*
 * Releases chunk n at n chunk durations after the start, on an absolute
 * schedule, pulling each chunk from chunkAt only when it is due, so a stream
 * of hours never sits in memory. A pause inserts a gap of wall-clock time
 * with no chunk after the chunk index it names, like a stalled sender. The
 * stream ends when the audio of the last chunk ends, not when it starts.
 */
export async function* pacedStream(count: number, chunkMs: number, chunkAt: (index: number) => Buffer, clock: Clock, stats: PacingStats, pause?: { afterIndex: number; ms: number }): AsyncGenerator<Buffer> {
  let startedAt = clock.now();
  for (let index = 0; index < count; index += 1) {
    if (pause && index === pause.afterIndex + 1) {
      await clock.sleep(pause.ms);
      startedAt += pause.ms;
    }
    const due = startedAt + index * chunkMs;
    await clock.sleep(Math.max(0, due - clock.now()));
    stats.maxLagMs = Math.max(stats.maxLagMs, clock.now() - due);
    yield chunkAt(index);
  }
  await clock.sleep(Math.max(0, startedAt + count * chunkMs - clock.now()));
}

export async function* burst(chunks: Buffer[]): AsyncGenerator<Buffer> {
  for (const chunk of chunks) {
    yield chunk;
  }
}
