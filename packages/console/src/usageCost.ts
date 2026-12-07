import type { Model } from "./assistantForm.js";
import type { Usage } from "./managementAPI.js";

type UsageRow = Usage["assistants"][number];

const usd = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });

/*
 * The cost of an Assistant's tokens at its model's price, in USD. Cached
 * input tokens are part of the input tokens and count at the cached rate.
 * Without the model, for example for a deleted Assistant, the cost is
 * unknown.
 */
export function costOf(
  row: UsageRow,
  model: Model | undefined,
): number | undefined {
  if (!model) {
    return undefined;
  }
  const price = model.price;
  const freshInput = row.inputTokens - row.cachedInputTokens;
  const perMillion =
    freshInput * price.usdPerMillionInputTokens +
    row.cachedInputTokens * price.usdPerMillionCachedInputTokens +
    row.outputTokens * price.usdPerMillionOutputTokens;
  return perMillion / 1_000_000;
}

export function formatCost(cost: number | undefined): string {
  if (cost === undefined) {
    return "—";
  }
  if (cost > 0 && cost < 0.01) {
    return "< $0.01";
  }
  return usd.format(cost);
}

export function formatEstimate(cost: number): string {
  const formatted = formatCost(cost);
  if (formatted.startsWith("<")) {
    return formatted;
  }
  return `≈ ${formatted}`;
}
