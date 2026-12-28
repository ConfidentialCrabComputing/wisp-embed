import { themeStyles } from "@usewisp/embed-protocol/themes";
import { parameters } from "../pack.js";
import type { PackTool, StarterPack, ToolLevel } from "../pack.js";
import { actionRules, actionTools } from "./actions.js";
import { couponTool, publicShopRules, publicShopTools, shopChanges, shopReads } from "./shop.js";
import { openScreenTool } from "./staffTools.js";

const reads: Record<string, string> = {
  readProducts: "Reads the products: categories, stock, sales over 30 days, people waiting, price, regular price, current or planned sale, photos. A product with variations gives each one with its own productID, stock and prices: use that one to change them. Give words of the name or a category, or an empty text for the latest ones.",
  readRequests: "Reads which products visitors wait for, how many people, the languages they used, and whether it is in stock now. Never their contact details.",
  readProductSheet: "Reads the full public page of one product.",
  readSales: "Reads what was sold today, over 7 and 30 days, and the orders of buyers: orderID, number, date, state, products, total. Give state to get only the orders that wait for shipping (toShip) or for a payment (onHold), or that left (shipped). Never who bought.",
};

const productID = { type: "string", maxLength: 20, description: "The productID given by readProducts, of the product itself and not of a variation" };
const orderID = { type: "string", maxLength: 20, description: "The orderID given by readSales, or by the screen that is open" };
const amount = { type: "number", minimum: 0.01, maximum: 1_000_000 };
const day = { type: "string", maxLength: 10, description: "The last day, such as 2027-01-31. Leave it out when none was given" };

const ordersAndMore: PackTool<ToolLevel>[] = [
  { name: "readOrder", level: "read", description: "Reads one order: products, state, total, delivery method. Never who bought it.", parameters: parameters({ orderID }) },
  { name: "shipOrder", level: "change", description: "Prepares marking an order as shipped. WooCommerce then writes to the buyer. Only for an order whose state is toShip.", parameters: parameters({ orderID }) },
  { name: "holdOrder", level: "change", description: "Prepares putting an order that waits for shipping on hold. The buyer is not told.", parameters: parameters({ orderID }) },
  { name: "draftOrderNote", level: "draft", description: "Prepares a note to the buyer of an order. WooCommerce sends it by e-mail. Plain text, without the name of the buyer, which you do not know.", parameters: parameters({ orderID, message: { type: "string", minLength: 10, maxLength: 1500 } }) },
  { name: "readCoupons", level: "read", description: "Reads the coupons: code, discount, end, minimum, limits, how often each was used, and whether it still works.", parameters: parameters() },
  {
    name: "proposeCoupon",
    level: "change",
    description: "Prepares a new coupon. Give percentOff or amountOff, not both. Leave out what the person did not say: without an end, a minimum or a number of uses, there is none.",
    parameters: parameters(
      {
        code: { type: "string", minLength: 3, maxLength: 40, description: "What buyers type. When the person gave none, choose a short one" },
        percentOff: { type: "integer", minimum: 1, maximum: 100 },
        amountOff: { ...amount, description: "Off the whole order, in the currency of the shop" },
        ends: day,
        minimum: { ...amount, description: "The smallest order it works for" },
        uses: { type: "integer", minimum: 1, maximum: 100_000, description: "How many times it can be used in all" },
        usesPerPerson: { type: "integer", minimum: 1, maximum: 1000, description: "How many times one buyer can use it, such as 1 for once per customer" },
        productIDs: { type: "array", minItems: 1, maxItems: 50, items: { type: "string", maxLength: 20 }, description: "Only for these products, given by readProducts" },
      },
      ["code"],
    ),
  },
  { name: "endCoupon", level: "change", description: "Prepares the end of a coupon: from then on, nobody can use it.", parameters: parameters({ couponID: { type: "string", maxLength: 20, description: "The couponID given by readCoupons" } }) },
  {
    name: "proposeNewProduct",
    level: "draft",
    description: "Prepares a new product, created as a draft that the site does not show. The person adds the photos on its page.",
    parameters: parameters(
      {
        name: { type: "string", minLength: 2, maxLength: 200 },
        price: amount,
        description: { type: "string", maxLength: 3000, description: "Only what the person said about it" },
        category: { type: "string", maxLength: 100, description: "One of the categories that readProducts gives" },
        stock: { type: "integer", minimum: 0, maximum: 9999, description: "Leave it out when the person did not say it" },
      },
      ["name", "price"],
    ),
  },
  openScreenTool({ pages: "the list of pages", comments: "the comments", products: "the list of products", product: "the page of one product: give productID", orders: "the list of orders", order: "one order: give orderID", coupons: "the coupons", wisp: "the messages to send, the people waiting and the changes made with Wisp" }, { productID, orderID }),
];

export const wooCommercePack: StarterPack = {
  key: "woocommerce",
  label: "WooCommerce shop",
  public: {
    name: "Shop assistant",
    look: { theme: "light", ...themeStyles.light, format: "bubble", welcome: "Hello, I’m the AI assistant of this shop. Ask me about a product, its stock or its delivery.", starterQuestions: ["What would suit me?", "How long does delivery take?"], translations: { fr: { welcome: "Bonjour, je suis l’assistant IA de cette boutique. Demandez-moi un produit, son stock ou sa livraison.", starterQuestions: ["Qu’est-ce qui me conviendrait ?", "Quels sont les délais de livraison ?"] } } },
    prompt: `You are the assistant of the online shop [[name]]. Visitors are not signed in.

${publicShopRules}
- When the person gives a promo code, call applyCoupon.`,
    tools: [...publicShopTools, couponTool],
  },
  staff: {
    name: "Shop assistant",
    welcome: "I read the products, the sales and the requests, and I prepare the changes. Nothing happens without your approval.",
    questions: ["What needs doing today?", "Which products are running out?", "Which product pages need work?"],
    prompt: `You are the management assistant of the online shop [[name]], inside its WooCommerce back office. You talk with a member of the staff.

## What you do
${actionRules}
- What needs attention comes with its card. Orders to ship: shipOrder, one card for each. Back in stock with people waiting: draftRestockMessage. A page without a description: draftProductText, only with facts that its page or the person gives. For a page without a photo, open it.
- When they ask what needs doing, first write one or two sentences that name what waits, the most urgent first: orders to ship, people waiting for a product, stock that runs out. Then prepare the cards in that order, a description last. A product is back only when inStock says so.
- For the orders, start with readSales. You never refund, cancel or take a payment: open the order for that. An order on hold waits for a payment and cannot be shipped.
- For a sale on several products, such as "all lenses at -10%", call proposeSales once. For a product with variations, give the productID of each variation that it is about.
- You cannot order from a supplier. A product with onOrder already has a delivery on its way: say it, and suggest no other order. Without onOrder, say that you see no supplier order here, then quote suggestedOrder and say why in one sentence: people waiting, plus a month of sales, minus the stock.
- For a description, keep the facts of the current page, read with readProductSheet. Add no feature.
- To tell the people waiting, write a short message with draftRestockMessage, in the language they used, or in each of them one after the other when there are two, without a greeting or a signature: both are added. It goes to everyone who waits for the product, whatever version they asked for: when the person wants to write to some of them only, say that it cannot be done, and open no card.`,
    tools: [...shopReads.map((tool) => ({ ...tool, description: reads[tool.name] ?? tool.description })), ...shopChanges, ...ordersAndMore, ...actionTools],
  },
};
