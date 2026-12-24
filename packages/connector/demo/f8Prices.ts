import { amountText, BusinessRefusal, isoDate } from "../node/business.js";
import type { Values } from "../node/business.js";
import type { ShopProduct } from "./f8.js";

export function euros(value: number): string {
  return `€${Number(amountText(value)).toLocaleString("en-GB", { minimumFractionDigits: (amountText(value).split(".")[1] ?? "").length })}`;
}

export function onSale(item: ShopProduct): boolean {
  const today = isoDate(new Date());
  return item.sale !== null && (item.starts ?? today) <= today && (item.ends ?? today) >= today;
}

export function priceOf(item: ShopProduct): number {
  if (onSale(item)) {
    return item.sale ?? item.regular;
  }
  return item.regular;
}

export const cents = (amount: number) => Math.round(amount * 100);
const isSamePrice = (item: ShopProduct, regular: number, sale: number) => cents(item.regular) === cents(regular) && item.sale !== null && cents(item.sale) === cents(sale);

/* What the person should know before approving a sale, first of all the price that the law lets a shop cross out. */
export function saleNote(item: ShopProduct, regular: number, sale: number): string {
  if (isSamePrice(item, regular, sale)) {
    return "Only the dates change. Both prices stay.";
  }
  const lowest = Math.min(item.lowest, priceOf(item));
  let rule = `Lowest price of the last 30 days: ${euros(lowest)}.`;
  if (regular > lowest) {
    rule = `Check before you approve: in the European Union, the crossed-out price must be the lowest of the last 30 days. That is ${euros(lowest)}, and this card crosses out ${euros(regular)}.`;
    if (sale >= lowest) {
      rule += " No price can be crossed out for this sale: it is not below that one. A lower sale price can.";
    }
  }
  if (item.lowestSince) {
    rule += ` Prices before ${item.lowestSince} are not known here.`;
  }
  return rule;
}

export function crossedOutPrice(item: ShopProduct, values: Values): number {
  const regular = Number(values.regularPrice);
  if (values.outcome === "lawful") {
    return Math.min(regular, item.lowest, priceOf(item));
  }
  return regular;
}

/* Raising a price and crossing it out the same day is what the law forbids, so doing it takes a deliberate second choice. The first choice never goes below the regular price of today, which would stay after the sale. */
export function saleOutcomes(item: ShopProduct, regular: number, sale: number) {
  const lowest = Math.min(item.lowest, priceOf(item));
  if (regular <= lowest || isSamePrice(item, regular, sale)) {
    return [];
  }
  const asIs = { key: "asIs", label: "Start it with my regular price anyway" };
  if (sale >= lowest || lowest < item.regular) {
    return [asIs];
  }
  return [{ key: "lawful", label: `Start the sale, regular price ${euros(lowest)}` }, asIs];
}

export function checkSale(values: Values): void {
  if (Number(values.salePrice) >= Number(values.regularPrice)) {
    throw new BusinessRefusal("The sale price must be below the regular price.");
  }
  checkDates(values);
}

export function checkDates(values: Values): void {
  const today = isoDate(new Date());
  if (values.ends && (values.ends < today || values.ends < (values.starts ?? ""))) {
    throw new BusinessRefusal("The end of the sale is already past, or before its start.");
  }
}

export function period(values: Values): string {
  let spoken = "";
  if (values.starts) {
    spoken += ` from ${values.starts}`;
  }
  if (values.ends) {
    spoken += ` until ${values.ends}`;
  }
  return spoken;
}

/** Says what the lawful choice left out, so that nobody thinks the regular price went up. */
export function notRaised(values: Values): string {
  if (Number(values.asked) <= Number(values.regularPrice)) {
    return "";
  }
  return `. The regular price did not go to ${euros(Number(values.asked))}: raise it once the sale is over`;
}
