import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

const realtimePreregistrationSchema = z.strictObject({
  version: z.literal(1),
  model: z.string().min(1),
  routerRepo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  comparator: z.string().min(1),
  chunkMs: z.number().int().positive(),
  reps: z.number().int().positive(),
  latencyRuns: z.number().int().positive(),
  sessionMarginMs: z.number().int().positive(),
  maxErrorRate: z.number().positive(),
  russianMaxRate: z.number().positive(),
  maxGapVsComparator: z.number().nonnegative(),
  endToDoneP95MaxMs: z.number().positive(),
  maxFailures: z.number().int().nonnegative(),
  bands: z.strictObject({ correctMax: z.number().positive(), garbageMin: z.number().positive() }),
  missingFinalIdleMs: z.number().int().positive(),
});

export type RealtimePreregistration = z.infer<typeof realtimePreregistrationSchema>;

export function loadRealtimePreregistration(file: string): { preregistration: RealtimePreregistration; hash: string } {
  const text = readFileSync(file, "utf8");
  return { preregistration: realtimePreregistrationSchema.parse(JSON.parse(text)), hash: createHash("sha256").update(text).digest("hex") };
}
