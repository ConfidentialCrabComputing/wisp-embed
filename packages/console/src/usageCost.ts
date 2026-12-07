const usd = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });

export interface CostSum {
  costUSD: number;
  records: number;
  unpricedRecords: number;
}

/*
 * The cost of usage whose model has a price. Records of a model that left
 * the catalogue have no price: when some of them are in the sum, the known
 * cost is a lower bound, and when all of them are, the cost is unknown.
 */
export function formatCost(sum: CostSum): string {
  if (sum.unpricedRecords > 0 && sum.unpricedRecords === sum.records) {
    return "—";
  }
  if (sum.unpricedRecords > 0) {
    return `≥ ${usd.format(sum.costUSD)}`;
  }
  if (sum.costUSD > 0 && sum.costUSD < 0.01) {
    return "< $0.01";
  }
  return usd.format(sum.costUSD);
}

export function formatEstimate(sum: CostSum): string {
  const formatted = formatCost(sum);
  if (formatted.startsWith("$")) {
    return `≈ ${formatted}`;
  }
  return formatted;
}
