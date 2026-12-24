import type { ProposalField } from "../src/contract.js";
import { amountText, BusinessRefusal, find, text } from "../node/business.js";
import type { Arguments, Collections, PreparedChange, Values } from "../node/business.js";
import type { ShopProduct } from "./f8.js";
import { cents, checkDates, euros, period, priceOf } from "./f8Prices.js";

const mostProducts = 50;

function percentOf(given: unknown): number {
  const percent = Number(given);
  if (!Number.isInteger(percent) || percent < 1 || percent > 90) {
    throw new BusinessRefusal("Give percentOff as a whole number from 1 to 90.");
  }
  return percent;
}

function chosenProducts(data: Collections, given: unknown): ShopProduct[] {
  if (!Array.isArray(given) || given.length === 0 || given.length > mostProducts) {
    throw new BusinessRefusal(`Give the productIDs, read with readProducts: 1 to ${mostProducts}.`);
  }
  return [...new Set(given.map(String))].map((productID) => find<ShopProduct>(data, "products", productID, `No product has the ID ${productID}. Read the list of products.`));
}

const namesOf = (items: ShopProduct[]) => items.map((item) => item.name).join(", ");
/** Whether the law lets the shop cross out its regular price: only when nobody could pay less in the last 30 days. */
const mayCrossOut = (item: ShopProduct) => cents(item.regular) <= cents(Math.min(item.lowest, priceOf(item)));

function countOf(items: ShopProduct[]): string {
  if (items.length === 1) {
    return items[0]?.name ?? "";
  }
  return `${items.length} products`;
}

/*
 * One sale over several products, as one card. A product whose regular price
 * the law does not let the shop cross out, or that has a sale of its own,
 * starts left out: a person has to tick it. A product that already costs
 * less is not on the card.
 */
export function proposeSales(data: Collections, args: Arguments): PreparedChange {
  const percent = percentOf(args.percentOff);
  const asked = chosenProducts(data, args.productIDs);
  const newPrice = (item: ShopProduct) => Math.round(cents(item.regular) * (1 - percent / 100)) / 100;
  const items = asked.filter((item) => cents(newPrice(item)) < cents(priceOf(item)));
  const cheaper = asked.filter((item) => !items.includes(item));
  const careful = items.filter((item) => item.sale !== null || !mayCrossOut(item));
  if (items.length === 0) {
    throw new BusinessRefusal(`Already sold for less than −${percent}%: ${namesOf(cheaper)}. End these sales first, or choose a higher percentage.`);
  }
  const dates = { starts: text(args, "starts"), ends: text(args, "ends") };
  checkDates(dates);
  const notes = [`Each price is ${percent}% below the regular price.`];
  if (careful.length > 0) {
    notes.push(`What starts unticked has a sale already, or sold for less lately. Check before you tick it: in the European Union, the crossed-out price must be the lowest of the last 30 days. That is ${careful.map((item) => `${euros(Math.min(item.lowest, priceOf(item)))} for ${item.name}`).join(", ")}.`);
  }
  if (cheaper.length > 0) {
    notes.push(`Not on this card, because they already cost less: ${namesOf(cheaper)}.`);
  }
  const lineOf = (item: ShopProduct): ProposalField => {
    let tick: ProposalField["tick"] = "in";
    if (careful.includes(item)) {
      tick = "out";
    }
    return { name: item.recordID, label: item.name, kind: "price", before: amountText(priceOf(item)), value: amountText(newPrice(item)), editable: true, unit: "€", tick };
  };
  const ticked = (values: Values) => items.filter((item) => values[item.recordID] !== "");
  return {
    title: `Put ${countOf(items)} on sale: −${percent}%`,
    note: notes.join(" "),
    outcomes: [{ key: "start", label: "Put on sale" }],
    fields: [
      ...items.map(lineOf),
      { name: "starts", label: "Starts", kind: "date", before: null, value: dates.starts, editable: true, optional: true },
      { name: "ends", label: "Ends", kind: "date", before: null, value: dates.ends, editable: true, optional: true },
    ],
    reads: items.map((item) => ({ collection: "products", recordID: item.recordID, fields: ["regular", "sale", "starts", "ends"] })),
    writes: (values) => {
      checkDates(values);
      const chosen = ticked(values);
      if (chosen.length === 0) {
        throw new BusinessRefusal("Tick at least one product.");
      }
      return chosen.map((item) => ({ collection: "products", recordID: item.recordID, changes: { sale: newPrice(item), starts: String(values.starts) || null, ends: String(values.ends) || null } }));
    },
    summary: (values) => `Sale of −${percent}%${period(values)}: ${namesOf(ticked(values))}`,
  };
}
