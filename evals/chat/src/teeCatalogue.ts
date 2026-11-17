import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { readRun } from "./results.js";
import type { Run } from "./results.js";
import type { Usage } from "./types.js";

const identifier = z.string().regex(/^[A-Za-z0-9][\w.-]*$/);

const modelSchema = z.looseObject({
  id: identifier,
  capabilities: z.array(z.string()).default(["text"]),
  inputCostPerMillion: z.number().nonnegative().optional(),
  cachedInputCostPerMillion: z.number().nonnegative().optional(),
  outputCostPerMillion: z.number().nonnegative().optional(),
});

const providerSchema = z.looseObject({
  id: identifier,
  name: z.string().min(1),
  baseUrl: z.string().min(1),
  models: z.array(modelSchema).min(1),
});

const providersSchema = z.array(providerSchema).min(1);

export type CatalogueProvider = z.infer<typeof providerSchema>;

export interface PairRates {
  inputPerMillion: number;
  cachedInputPerMillion: number | null;
  outputPerMillion: number;
}

export interface CataloguePair {
  pairID: string;
  provider: string;
  model: string;
  imageCapable: boolean;
  rates: PairRates | null;
}

export interface CatalogueSnapshot {
  createdAt: string;
  source: string;
  sourceFile: string;
  endpoint: string;
  catalogueHash: string;
  baseline: string;
  providers: CatalogueProvider[];
  pairs: CataloguePair[];
}

export const snapshotFile = "catalogue.json";
const basketCachedShare = 0.5;

export function parseCatalogue(text: string): CatalogueProvider[] {
  const providers = providersSchema.parse(JSON.parse(text));
  return providers.map(({ apiKey: _apiKey, ...provider }) => provider);
}

export function catalogueHash(providers: CatalogueProvider[]): string {
  return createHash("sha256").update(JSON.stringify(providers)).digest("hex");
}

function ratesOf(model: CatalogueProvider["models"][number]): PairRates | null {
  if (model.inputCostPerMillion === undefined || model.outputCostPerMillion === undefined) {
    return null;
  }
  return { inputPerMillion: model.inputCostPerMillion, cachedInputPerMillion: model.cachedInputCostPerMillion ?? null, outputPerMillion: model.outputCostPerMillion };
}

export function cataloguePairs(providers: CatalogueProvider[]): CataloguePair[] {
  return providers.flatMap((provider) =>
    provider.models.map((model) => ({
      pairID: `${provider.id}:${model.id}`,
      provider: provider.id,
      model: model.id,
      imageCapable: model.capabilities.includes("images"),
      rates: ratesOf(model),
    })),
  );
}

export function pinnedModel(pair: Pick<CataloguePair, "provider" | "model">): string {
  return `${pair.provider}:fixed:${pair.model}`;
}

export function pairDirectory(catalogueDirectory: string, pair: Pick<CataloguePair, "provider" | "model">): string {
  return path.join(catalogueDirectory, "pairs", pair.provider, pair.model);
}

function attemptDirectories(directory: string): string[] {
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory)
    .filter((entry) => /^\d+$/.test(entry))
    .sort((left, right) => Number(left) - Number(right))
    .map((entry) => path.join(directory, entry));
}

export function latestAttempt(catalogueDirectory: string, pair: Pick<CataloguePair, "provider" | "model">): { attempts: string[]; latest?: Run } {
  const attempts = attemptDirectories(pairDirectory(catalogueDirectory, pair));
  const last = attempts.at(-1);
  if (!last || !existsSync(path.join(last, "summary.json"))) {
    return { attempts };
  }
  return { attempts, latest: readRun(last) };
}

export function readSnapshot(catalogueDirectory: string): CatalogueSnapshot {
  return JSON.parse(readFileSync(path.join(catalogueDirectory, snapshotFile), "utf8")) as CatalogueSnapshot;
}

export function cacheAwareCost(usage: Usage, rates: PairRates): number {
  const freshInput = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  const cachedRate = rates.cachedInputPerMillion ?? rates.inputPerMillion;
  return (freshInput * rates.inputPerMillion + usage.cachedInputTokens * cachedRate + usage.outputTokens * rates.outputPerMillion) / 1_000_000;
}

export function basketUsage(baseline: Run): Usage {
  const attempts = baseline.summary.scoredAttempts + baseline.summary.errorAttempts;
  const inputTokens = baseline.summary.modelUsage.inputTokens / attempts;
  return { inputTokens, cachedInputTokens: inputTokens * basketCachedShare, outputTokens: baseline.summary.modelUsage.outputTokens / attempts };
}
