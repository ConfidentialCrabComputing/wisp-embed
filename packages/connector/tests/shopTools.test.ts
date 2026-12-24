import { beforeEach, expect, it } from "vitest";
import type { Cart, CartLine } from "../src/site/cart.js";
import { shopTools } from "../src/site/shopTools.js";
import type { Goods, SiteTool } from "../src/site/shopTools.js";

const tripod: Goods = { productID: "14", name: "Corde 3 tripod", price: "€240", onSale: false, inStock: true, availability: "14 in stock", page: "/corde", image: "/corde.jpg", choices: [] };
const lens: Goods = { ...tripod, productID: "11", name: "Halden 35", price: "€890", page: "/halden", choices: ["Sony E", "Nikon Z"] };
const gone: Goods = { ...tripod, productID: "12", name: "Norr 50", inStock: false, availability: "Out of stock", page: "/norr" };
const given = { contact: "", locale: "en" as const };
let lines: CartLine[];
let tools: Record<string, SiteTool>;

const cart: Cart = {
  read: async () => ({ lines: structuredClone(lines), total: `€${lines.reduce((sum, line) => sum + line.quantity, 0)}`, cartPage: "/cart", checkoutPage: "/checkout" }),
  add: async (productID, quantity, choice) => {
    if (productID === "12") {
      throw new Error("Norr 50 is out of stock.");
    }
    const line = lines.find((entry) => entry.productID === productID && entry.choice === choice);
    if (line) {
      line.quantity += quantity;
      return;
    }
    lines.push({ lineID: `${productID}|${choice}`, productID, name: productID, choice, quantity, total: "€1" });
  },
  set: async (lineID, quantity) => {
    lines = lines.map((line) => ({ ...line, quantity: [line.quantity, quantity][Number(line.lineID === lineID)] ?? 0 })).filter((line) => line.quantity > 0);
  },
};

interface Shown {
  title?: string;
  items: { title: string; buttons: { label: string; tool?: string; say?: string; args?: Record<string, unknown> }[] }[];
  buttons: { label: string; tool?: string; args?: Record<string, unknown> }[];
}

async function use(name: string, args: Record<string, unknown>): Promise<{ result: unknown; view: Shown }> {
  const tool = tools[name] as SiteTool;
  const result = await tool.run(args, given);
  return { result, view: (await tool.view?.(result, { args, locale: "en" })) as Shown };
}

beforeEach(() => {
  lines = [{ lineID: "9|", productID: "9", name: "Bag", choice: "", quantity: 1, total: "€1" }];
  tools = shopTools(cart, async (productIDs) => [tripod, lens, gone].filter((goods) => productIDs.includes(goods.productID)));
});

it("adds what was asked, shows it, and takes it back exactly", async () => {
  const { result, view } = await use("addToCart", { items: [{ productID: "14", quantity: 2 }, { productID: "12", quantity: 1 }] });
  expect(result).toMatchObject({ basket: { lines: [{ productID: "9" }, { productID: "14", quantity: 2 }] }, problems: ["Norr 50 is out of stock."] });
  expect([view.title, view.items.map((item) => item.title)]).toEqual(["Added to your basket", ["2 × 14"]]);
  const undo = view.buttons.find((button) => button.label === "Undo");
  await use(undo?.tool ?? "", undo?.args ?? {});
  expect(lines.map((line) => [line.productID, line.quantity])).toEqual([["9", 1]]);
});

it("changes and empties the basket, and can put a removed line back", async () => {
  const { view } = await use("changeCart", { lines: [{ lineID: "9|", quantity: 0 }] });
  expect(lines).toEqual([]);
  const undo = view.buttons.find((button) => button.label === "Undo");
  await use(undo?.tool ?? "", undo?.args ?? {});
  expect(lines.map((line) => [line.productID, line.quantity])).toEqual([["9", 1]]);
});

it("refuses when nothing could be added", async () => {
  await expect(use("addToCart", { items: [{ productID: "12", quantity: 1 }] })).rejects.toThrow("out of stock");
});

it("shows products with the buttons that make sense, and keeps the pictures from the model", async () => {
  const { result, view } = await use("showProducts", { productIDs: ["14", "11", "12"] });
  expect(JSON.stringify(result)).not.toContain("corde.jpg");
  expect(view.items.map((item) => item.buttons.map((button) => button.label))).toEqual([["Add to basket", "See it"], ["Add in Sony E", "Add in Nikon Z", "See it"], ["Tell me when it is back", "See it"]]);
  const known = await use("showProducts", { productIDs: ["11"], choice: "Sony E" });
  expect(known.view.items[0]?.buttons[0]?.args).toEqual({ items: [{ productID: "11", quantity: 1, choice: "Sony E" }] });
});
