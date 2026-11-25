export function dot(a: Float32Array, b: Float32Array): number {
  const length = Math.min(a.length, b.length);
  let sum = 0;
  for (let index = 0; index < length; index += 1) {
    sum += (a[index] ?? 0) * (b[index] ?? 0);
  }
  return sum;
}

export function relativeCutoff<T extends { score: number }>(scored: T[], cutoffDelta: number): T[] {
  const best = scored.reduce((max, candidate) => Math.max(max, candidate.score), Number.NEGATIVE_INFINITY);
  return scored.filter((candidate) => candidate.score > 0 && candidate.score >= best - cutoffDelta).sort((a, b) => b.score - a.score);
}
