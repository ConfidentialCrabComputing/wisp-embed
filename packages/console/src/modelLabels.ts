import type { Model } from "./assistantForm.js";

export function priceLabel(model: Model): string {
  const { usdPerMillionInputTokens, usdPerMillionOutputTokens } = model.price;
  return `$${usdPerMillionInputTokens} in / $${usdPerMillionOutputTokens} out per million tokens`;
}

export function regionLabel(model: Model): string {
  return [...new Set(model.regions.map((entry) => entry.region).filter((region) => region !== null))].join(", ");
}

export function modelOptionLabel(model: Model): string {
  return [model.label, priceLabel(model), regionLabel(model)].filter((part) => part !== "").join(" — ");
}

export function modelLabel(models: Model[], modelID: string): string {
  return models.find((model) => model.modelID === modelID)?.label ?? modelID;
}
