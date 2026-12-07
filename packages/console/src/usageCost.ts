const usd = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });

export function addCost(
  sum: number | null,
  cost: number | null,
): number | null {
  if (sum === null || cost === null) {
    return null;
  }
  return sum + cost;
}

export function formatCost(cost: number | null): string {
  if (cost === null) {
    return "—";
  }
  if (cost > 0 && cost < 0.01) {
    return "< $0.01";
  }
  return usd.format(cost);
}

export function formatEstimate(cost: number | null): string {
  const formatted = formatCost(cost);
  if (cost === null || formatted.startsWith("<")) {
    return formatted;
  }
  return `≈ ${formatted}`;
}
