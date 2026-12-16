export interface IdleTimings {
  idleAudioMs: number;
  idleLagMs: number;
}

/*
 * The idle rule of ADR 0005: idle once the audio forwarded at least idleLagMs
 * ago is idleAudioMs or more past the audio forwarded when the text last
 * changed, so about 35 seconds after the last new text.
 */
export function createIdleRule(timings: IdleTimings) {
  const samples: { at: number; forwardedMs: number }[] = [];
  let laggedMs = 0;
  let textForwardedMs = 0;
  return {
    forwarded: (at: number, forwardedMs: number) => {
      samples.push({ at, forwardedMs });
    },
    textChanged: (forwardedMs: number) => {
      textForwardedMs = forwardedMs;
    },
    idle: (at: number) => {
      const cutoff = at - timings.idleLagMs;
      let sample = samples[0];
      while (sample && sample.at <= cutoff) {
        laggedMs = sample.forwardedMs;
        samples.shift();
        sample = samples[0];
      }
      return laggedMs - textForwardedMs >= timings.idleAudioMs;
    },
  };
}
