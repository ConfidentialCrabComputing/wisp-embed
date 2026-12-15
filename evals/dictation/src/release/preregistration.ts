import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const releaseSchema = z.looseObject({
  version: z.literal(1),
  issue: z.literal(180),
  model: z.string().min(1),
  routerRepo: z.string().min(1),
  chunks: z.strictObject({
    chunkMs: z.array(z.number().int().positive()).length(2),
    reps: z.number().int().positive(),
    latencyRuns: z.number().int().positive(),
    sessionMarginMs: z.number().int().positive(),
    maxErrorRate: z.number().positive(),
    russianMaxRate: z.number().positive(),
    endToDoneP95MaxMs: z.number().positive(),
    maxGapVs250: z.number().nonnegative(),
    maxFailures: z.number().int().nonnegative(),
  }),
  long: z.strictObject({
    languages: z.array(z.string().min(2)).min(1),
    targetReferenceBytes: z.number().int().positive(),
    silenceBetweenClipsMs: z.number().int().nonnegative(),
    windowMs: z.number().int().positive(),
    maxErrorRate: z.number().positive(),
    russianMaxRate: z.number().positive(),
    maxGapVsShortClips: z.number().nonnegative(),
    endToDoneMaxMs: z.number().positive(),
    retryBeforeSocket: z.number().int().nonnegative(),
    parallel: z.number().int().positive(),
  }),
  fullStack: z.strictObject({ longMinutes: z.number().positive(), soakMinutes: z.number().positive(), soakSpeechEverySeconds: z.number().positive() }),
  coldStart: z.strictObject({
    starts: z.number().int().positive(),
    spacingSeconds: z.number().nonnegative(),
    startsPerEndUser: z.number().int().positive(),
    putToAcceptMaxMs: z.number().positive(),
    captureToAcceptMaxMs: z.number().positive(),
    maxFallbackRate: z.number().nonnegative(),
  }),
  gateway: z.strictObject({ pausesMs: z.array(z.number().int().positive()), burstSeconds: z.number().positive() }),
});

export type ReleasePreregistration = z.infer<typeof releaseSchema>;

export const releasePreregistrationFile = "preregistration-release.json";

export function loadReleasePreregistration(packageRoot: string): { preregistration: ReleasePreregistration; hash: string } {
  const text = readFileSync(path.join(packageRoot, releasePreregistrationFile), "utf8");
  return { preregistration: releaseSchema.parse(JSON.parse(text)), hash: createHash("sha256").update(text).digest("hex") };
}
