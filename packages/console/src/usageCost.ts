export const usd = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "USD",
});

export interface CostSum {
  costUSD: number;
  unpricedRecords: number;
  tokenRecords: number;
}

export function formatCost(sum: CostSum): string {
  if (sum.unpricedRecords > 0 && sum.unpricedRecords === sum.tokenRecords) {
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
