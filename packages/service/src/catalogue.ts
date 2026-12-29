import { z } from "zod";

const rateSchema = z.number().finite().min(0);

const proxyProviderSchema = z.looseObject({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/),
  inputCostPerMillion: rateSchema.optional(),
  cachedInputCostPerMillion: rateSchema.optional(),
  outputCostPerMillion: rateSchema.optional(),
});

const proxyModelSchema = z.looseObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  capabilities: z.array(z.string()).default([]),
  context_length: z.int().min(16_384).optional(),
  providers: z.array(z.unknown()).default([]),
});

const proxyModelsSchema = z.looseObject({ data: z.array(z.unknown()) });

export interface CataloguePolicy {
  defaultModelID: string;
  outputTokens: number;
  outputTokensByModel: Record<string, number>;
}

export const productionCataloguePolicy: CataloguePolicy = { defaultModelID: "deepseek-v4-1-flash", outputTokens: 8192, outputTokensByModel: { "kimi-k3-1-pro": 16_384 } };

export interface CatalogueProvider {
  providerID: string;
  rates: { inputPerMillion: number; cachedInputPerMillion: number | null; outputPerMillion: number };
}

export interface CatalogueModel {
  modelID: string;
  label: string;
  default: boolean;
  images: boolean;
  contextTokens: number;
  outputTokens: number;
  providers: CatalogueProvider[];
}

export interface Catalogue {
  readonly models: CatalogueModel[];
  readonly defaultModel: CatalogueModel | undefined;
  readonly defaultModelID: string;
  find: (modelID: string) => CatalogueModel | undefined;
  unlisted: (modelID: string) => CatalogueModel;
}

export interface LiveCatalogue extends Catalogue {
  replace: (models: CatalogueModel[]) => boolean;
}

interface PublicModel {
  modelID: string;
  label: string;
  default: boolean;
  images: boolean;
  outputTokens: number;
  price: { usdPerMillionInputTokens: number; usdPerMillionCachedInputTokens: number; usdPerMillionOutputTokens: number };
  regions: { providerID: string; region: null }[];
}

/*
 * Names a model from its ID, as the Wisp desktop does: "kimi-k2-6" gives
 * "Kimi K2.6" and "qwen4-35b-a3b" gives "QWEN4 35B A3B". A token of digits
 * after a token with a digit joins it with a dot; a token with a digit or of
 * three letters or fewer is written in capitals; any other token starts with
 * a capital.
 */
export function modelDisplayName(modelID: string): string {
  const words: string[] = [];
  for (const token of modelID.split("-")) {
    const previous = words.at(-1);
    if (/^\d+$/.test(token) && previous !== undefined && /\d/.test(previous)) {
      words[words.length - 1] = `${previous}.${token}`;
    } else if (/\d/.test(token) || token.length <= 3) {
      words.push(token.toUpperCase());
    } else {
      words.push(token.charAt(0).toUpperCase() + token.slice(1));
    }
  }
  return words.join(" ");
}

function pricedProvider(value: unknown): CatalogueProvider | undefined {
  const parsed = proxyProviderSchema.safeParse(value);
  if (!parsed.success) {
    return undefined;
  }
  const { id, inputCostPerMillion, cachedInputCostPerMillion, outputCostPerMillion } = parsed.data;
  if (inputCostPerMillion === undefined || outputCostPerMillion === undefined) {
    return undefined;
  }
  return { providerID: id, rates: { inputPerMillion: inputCostPerMillion, cachedInputPerMillion: cachedInputCostPerMillion ?? null, outputPerMillion: outputCostPerMillion } };
}

function outputTokensFor(policy: CataloguePolicy, modelID: string): number {
  if (Object.hasOwn(policy.outputTokensByModel, modelID)) {
    return policy.outputTokensByModel[modelID] ?? policy.outputTokens;
  }
  return policy.outputTokens;
}

function usableModel(value: unknown, policy: CataloguePolicy): Omit<CatalogueModel, "default"> | undefined {
  const parsed = proxyModelSchema.safeParse(value);
  if (!parsed.success) {
    return undefined;
  }
  const model = parsed.data;
  const contextTokens = model.context_length;
  const outputTokens = outputTokensFor(policy, model.id);
  const providers = model.providers.map(pricedProvider).filter((provider) => provider !== undefined);
  if (contextTokens === undefined || contextTokens <= outputTokens || providers.length === 0) {
    return undefined;
  }
  return { modelID: model.id, label: modelDisplayName(model.id), images: model.capabilities.includes("images"), contextTokens, outputTokens, providers };
}

/*
 * Reads wisp-proxy's GET /v1/models body. A model is kept when it has a known
 * context larger than its output budget and at least one provider with input
 * and output rates; other models and providers are left out. The default is
 * the policy's model when the proxy lists it, else the first kept model. A
 * body with no kept model is refused.
 */
export function catalogueModelsFrom(value: unknown, policy: CataloguePolicy): CatalogueModel[] {
  const parsed = proxyModelsSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("The proxy model list is invalid");
  }
  const models = new Map<string, Omit<CatalogueModel, "default">>();
  for (const entry of parsed.data.data) {
    const model = usableModel(entry, policy);
    if (model && !models.has(model.modelID)) {
      models.set(model.modelID, model);
    }
  }
  const [first] = models.values();
  if (!first) {
    throw new Error("The proxy lists no usable model");
  }
  let defaultModelID = first.modelID;
  if (models.has(policy.defaultModelID)) {
    defaultModelID = policy.defaultModelID;
  }
  return [...models.values()].map((model) => ({ ...model, default: model.modelID === defaultModelID }));
}

function sameModelIDs(first: CatalogueModel[], second: CatalogueModel[]): boolean {
  return first.length === second.length && first.every((model, index) => model.modelID === second[index]?.modelID);
}

/*
 * Holds the catalogue that the last good read of wisp-proxy's model list
 * gave, empty before the first one. The default model ID is the catalogue's
 * default, else the policy's. unlisted() stands for a model that the
 * catalogue does not hold: it has no provider, so a Turn on it fails
 * modelUnavailable without a model call.
 */
export function createCatalogue(policy: CataloguePolicy, initial: CatalogueModel[] = []): LiveCatalogue {
  let models = initial;
  let byID = new Map(models.map((model) => [model.modelID, model]));
  const defaultModel = () => models.find((model) => model.default);
  return {
    get models() {
      return models;
    },
    get defaultModel() {
      return defaultModel();
    },
    get defaultModelID() {
      return defaultModel()?.modelID ?? policy.defaultModelID;
    },
    find: (modelID) => byID.get(modelID),
    unlisted: (modelID) => ({ modelID, label: modelDisplayName(modelID), default: false, images: false, contextTokens: Number.MAX_SAFE_INTEGER, outputTokens: outputTokensFor(policy, modelID), providers: [] }),
    replace: (next) => {
      const changed = !sameModelIDs(models, next);
      models = next;
      byID = new Map(models.map((model) => [model.modelID, model]));
      return changed;
    },
  };
}

export function publicModel(model: CatalogueModel): PublicModel {
  const highest = (rateOf: (rates: CatalogueProvider["rates"]) => number) => Math.max(...model.providers.map((provider) => rateOf(provider.rates)));
  return {
    modelID: model.modelID,
    label: model.label,
    default: model.default,
    images: model.images,
    outputTokens: model.outputTokens,
    price: {
      usdPerMillionInputTokens: highest((rates) => rates.inputPerMillion),
      usdPerMillionCachedInputTokens: highest((rates) => rates.cachedInputPerMillion ?? rates.inputPerMillion),
      usdPerMillionOutputTokens: highest((rates) => rates.outputPerMillion),
    },
    regions: model.providers.map((provider) => ({ providerID: provider.providerID, region: null })),
  };
}
