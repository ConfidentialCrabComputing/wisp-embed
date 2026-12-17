import { readFileSync } from "node:fs";
import { z } from "zod";
import { isUnique } from "./fieldSchemas.js";

const rateSchema = z.number().finite().min(0);

const providerSchema = z.strictObject({
  providerID: z.string().regex(/^[a-z0-9-]{1,64}$/),
  region: z.string().min(1).nullable(),
  regionSource: z.url({ protocol: /^https$/ }),
  regionRetrievedAt: z.iso.date(),
  rates: z.strictObject({ inputPerMillion: rateSchema, cachedInputPerMillion: rateSchema.nullable(), outputPerMillion: rateSchema }),
});

const outputTokensSchema = z.int().min(256).max(65_536);

const modelSchema = z.strictObject({
  modelID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, { message: "A model id is letters, digits, dots, dashes and underscores" }),
  label: z.string().min(1).max(60),
  default: z.boolean(),
  images: z.boolean(),
  contextTokens: z.int().min(16_384),
  outputTokens: outputTokensSchema.optional(),
  providers: z
    .array(providerSchema)
    .min(1)
    .refine((providers) => isUnique(providers.map((provider) => provider.providerID)), { message: "A provider is listed twice" }),
});

const catalogueSchema = z
  .strictObject({
    verdict: z.string().min(1),
    outputTokens: outputTokensSchema,
    models: z.array(modelSchema).min(1),
  })
  .superRefine((catalogue, context) => {
    if (!isUnique(catalogue.models.map((model) => model.modelID))) {
      context.addIssue({ code: "custom", message: "A model id is listed twice", path: ["models"] });
    }
    if (catalogue.models.filter((model) => model.default).length !== 1) {
      context.addIssue({ code: "custom", message: "Exactly one model must be the default", path: ["models"] });
    }
    catalogue.models.forEach((model, index) => {
      if (model.contextTokens <= (model.outputTokens ?? catalogue.outputTokens)) {
        context.addIssue({ code: "custom", message: `The context of ${model.modelID} must be larger than its outputTokens`, path: ["models", index, "contextTokens"] });
      }
    });
  });

export type CatalogueModel = z.output<typeof modelSchema> & { outputTokens: number };

export interface Catalogue {
  models: CatalogueModel[];
  defaultModel: CatalogueModel;
  find: (modelID: string) => CatalogueModel | undefined;
}

interface PublicModel {
  modelID: string;
  label: string;
  default: boolean;
  images: boolean;
  outputTokens: number;
  price: { usdPerMillionInputTokens: number; usdPerMillionCachedInputTokens: number; usdPerMillionOutputTokens: number };
  regions: { providerID: string; region: string | null }[];
}

export function parseCatalogue(value: unknown): Catalogue {
  const parsed = catalogueSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "catalogue"}: ${issue.message}`);
    throw new Error(`The model catalogue is invalid: ${issues.join("; ")}`);
  }
  const { outputTokens } = parsed.data;
  const models = parsed.data.models.map((model) => ({ ...model, outputTokens: model.outputTokens ?? outputTokens }));
  const byID = new Map(models.map((model) => [model.modelID, model]));
  const [defaultModel] = models.filter((model) => model.default);
  if (!defaultModel) {
    throw new Error("The model catalogue is invalid: models: Exactly one model must be the default");
  }
  return { models, defaultModel, find: (modelID) => byID.get(modelID) };
}

export function loadCatalogue(path: string): Catalogue {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("The model catalogue could not be read as JSON");
  }
  return parseCatalogue(value);
}

export function publicModel(model: CatalogueModel): PublicModel {
  const highest = (rateOf: (rates: CatalogueModel["providers"][number]["rates"]) => number) => Math.max(...model.providers.map((provider) => rateOf(provider.rates)));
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
    regions: model.providers.map((provider) => ({ providerID: provider.providerID, region: provider.region })),
  };
}
