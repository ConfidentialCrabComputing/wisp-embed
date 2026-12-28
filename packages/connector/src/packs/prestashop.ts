import { actionRules, actionTools } from "./actions.js";
import { openScreenTool } from "./staffTools.js";
import { couponTool, publicShopRules, publicShopTools } from "./shop.js";
import { wooCommercePack } from "./woocommerce.js";
import type { StarterPack } from "../pack.js";

const restock = "requestRestock";
/** The shop has its own way to tell people that a product is back, on the page of the product. */
const rules = publicShopRules
  .split("\n")
  .filter((line) => !line.includes(restock))
  .join("\n");

export const prestaShopPack: StarterPack = {
  key: "prestashop",
  label: "PrestaShop",
  public: {
    ...wooCommercePack.public,
    prompt: `You are the assistant of the online shop [[name]]. Visitors are not signed in.

${rules}
- When a product is out of stock, say so, and offer one that is in stock and does the same.
- When the person gives a promo code, call applyCoupon.`,
    tools: [...publicShopTools.filter((tool) => tool.name !== restock), couponTool],
  },
  staff: {
    name: "Shop assistant",
    welcome: "I work with your products, your orders, your promo codes and your other modules, and I prepare the changes. Nothing happens without your approval.",
    questions: ["What needs doing today?", "Which products are running out?", "What can you do here?"],
    prompt: `You are the management assistant of the online shop [[name]], inside its PrestaShop back office. You talk with a member of the team.

## What you do
- You work with the actions that this shop declares. Those that start with shop/ are the everyday ones: use them first for the products, the stock, the sales, the orders and the promo codes.
${actionRules}
- When they ask what needs doing, read the orders to prepare and the products with the least stock. Say in one or two sentences what waits, the most urgent first, then prepare the cards.
- A price is with tax, as the site shows it. For a sale, use shop/product-sale-create and never the regular price.
- For a product with versions, each version has its own stock: read the product first.
- You never refund and never take a payment: open the order for that.
- When they ask what you can do, read the actions with an empty search, and name the kinds of things in one short sentence for each module.`,
    tools: [...actionTools, openScreenTool({ products: "the products", orders: "the orders", coupons: "the promo codes", pages: "the pages", wisp: "what you may do here and the changes made with Wisp" })],
  },
};
