import { z } from "zod";
import { languages } from "./normalization.js";

const rate = z.number().nonnegative().nullable();

const rateSummarySchema = z.object({ mean: rate, stddev: rate, perRep: z.array(rate) });

const languageSummarySchema = rateSummarySchema.extend({ metric: z.enum(["wer", "cer"]), samples: z.number().int().nonnegative() });

const latencySummarySchema = z.object({
  codec: z.string(),
  samples: z.number().int().nonnegative(),
  p50: rate,
  p95: rate,
  clipSeconds: z.number().nonnegative().nullable(),
});

export const summarySchema = z.object({
  measuredErrors: z.number().int().nonnegative(),
  clipSuccesses: z.record(z.string(), z.number().int().nonnegative()),
  languages: z.record(z.enum(languages), languageSummarySchema),
  overallWer: rateSummarySchema,
  hallucinations: z.object({ count: z.number().int().nonnegative(), samples: z.number().int().nonnegative(), clipIDs: z.array(z.string()) }),
  latency: z.partialRecord(z.enum(["webm", "mp4"]), latencySummarySchema),
  errors: z.object({ count: z.number().int().nonnegative(), byKind: z.record(z.string(), z.number().int().nonnegative()) }),
  totals: z.object({ seconds: z.number().nonnegative(), cost: z.number().nonnegative() }),
  providers: z.array(z.string()),
  upstreamModels: z.array(z.string()),
});

export type RateSummary = z.infer<typeof rateSummarySchema>;
export type LanguageSummary = z.infer<typeof languageSummarySchema>;
export type Summary = z.infer<typeof summarySchema>;
