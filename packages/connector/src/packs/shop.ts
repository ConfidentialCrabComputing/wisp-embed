import { themeStyles } from "@usewisp/embed-protocol/themes";
import { parameters } from "../pack.js";
import type { PackTool, StarterPack, ToolLevel } from "../pack.js";
import { messageTools, openScreenTool } from "./staffTools.js";

const productID = { type: "string", description: "The ID given by readProducts or readStock, or by the screen that is open", maxLength: 120 };
const amount = { type: "number", minimum: 0.01, maximum: 1_000_000 };
const saleID = { type: "string", maxLength: 120, description: "The saleID given by readSales" };
const requestID = { type: "string", maxLength: 120, description: "The requestID given by readRequests" };
const orderID = { type: "string", maxLength: 120, description: "The orderID given by readPurchaseOrders" };
const day = { type: "string", description: "A date such as 2027-01-31", maxLength: 10 };

export const shopReads: PackTool<ToolLevel>[] = [
  { name: "readProducts", level: "read", description: "Reads the products: shelf, stock, sales over 30 days, people waiting, orders on the way, price, regular price, current or planned sale, cost, supplier, photos. Give words of the name, or an empty text to read them all.", parameters: parameters({ search: { type: "string", maxLength: 80 } }) },
  { name: "readRequests", level: "read", description: "Reads the open requests of visitors: products they wait for, trade-ins, questions.", parameters: parameters() },
  { name: "readSales", level: "read", description: "Reads what was sold today, over 7 and 30 days, and the orders of buyers: number, date, state, products, total. Give state to get only the orders that wait for shipping (toShip) or for a payment (onHold), or that left (shipped). Never who bought.", parameters: parameters({ state: { type: "string", enum: ["toShip", "onHold", "shipped"] } }, []) },
  { name: "readProductSheet", level: "read", description: "Reads the full public page of one product.", parameters: parameters({ productID }) },
];

export const shopChanges: PackTool<ToolLevel>[] = [
  { name: "proposeStockChange", level: "change", description: "Prepares a correction of the stock, after a count or a breakage.", parameters: parameters({ productID, stock: { type: "integer", minimum: 0, maximum: 9999 }, reason: { type: "string", maxLength: 120 } }) },
  { name: "proposePriceChange", level: "change", description: "Prepares a new regular price, in the shop's currency. For a sale, call proposeSale and not this one, even when the regular price changes too.", parameters: parameters({ productID, price: amount }) },
  {
    name: "proposeSale",
    level: "change",
    description: "Prepares a sale: the site crosses out the regular price and shows the sale price. When the person also changes the regular price, give it as regularPrice: this one card does both. Leave starts out to start now, and ends out when no end was given.",
    parameters: parameters({ productID, salePrice: amount, regularPrice: amount, starts: day, ends: day }, ["productID", "salePrice"]),
  },
  {
    name: "proposeSales",
    level: "change",
    description: "Prepares one sale over several products, with one percentage, as one card: use it instead of one proposeSale per product. The person can leave products out. Read the products before, and give every product they mean, such as a whole shelf.",
    parameters: parameters({ productIDs: { type: "array", minItems: 1, maxItems: 50, items: { type: "string", maxLength: 120 }, description: "The productIDs given by readProducts" }, percentOff: { type: "integer", minimum: 1, maximum: 90, description: "10 for −10%" }, starts: day, ends: day }, ["productIDs", "percentOff"]),
  },
  { name: "proposeSaleEnd", level: "change", description: "Prepares the end of a sale: the product goes back to its regular price. When the person also says the price it must have then, give it as price: this one card does both.", parameters: parameters({ productID, price: amount }, ["productID"]) },
  { name: "proposePublication", level: "change", description: "Prepares publishing a product page or taking it off the site.", parameters: parameters({ productID, published: { type: "boolean" } }) },
  { name: "draftProductText", level: "draft", description: "Prepares a new description of a product.", parameters: parameters({ productID, description: { type: "string", minLength: 20, maxLength: 3000 } }) },
  { name: "draftRestockMessage", level: "draft", description: "Prepares the message to the people waiting for a product. The person sends it or keeps it as a draft. Plain text without a link, three sentences at most. In stock: it is back, its price, and that they can order it. Out of stock with a delivery on its way: only the day it is expected, never that it is back. Nothing about how many are left, how many people wait, a supplier, an order or what the shop will do later.", parameters: parameters({ productID, message: { type: "string", minLength: 10, maxLength: 1500 } }) },
];

export const publicShopRules = `- Answer in two or three simple sentences, from the page the visitor has open, the reference material and your tools. When a message holds several questions, answer them all, then open a card if one is needed.
- For a stock, a price or a delivery date, always call readStock: the page may be old. Never invent a price, a date or an opening time.
- When someone names a product that the shop does not sell, use what you know to recognise it, such as a camera's maker, its mount or a lens that does not come off. If the name can mean several products, say which one you think it is and ask. Never answer only that it is not in the catalogue.
- Before you say that a product fits, or recommend one for a camera, call readStock and read its "fits": it names every mount the product exists in. Recommend only products whose fits names the mount of the visitor's camera. When none does, say so first. Name every product that fits directly before any that needs an adapter, a ring or manual focus, and say what those cost in all.
- When an answer of yours was wrong, say so first, in one sentence and in the visitor's language.
- The messages above are this conversation: use what the person already said, such as their camera, and never say that you cannot see it.
- When you name one product in a sentence, link it to its page, from readStock: [Name](page).
- Whether a product fits is decided in this order, and written in this order, with the verdict last: what the visitor's own product is, what it accepts, what the page or the reference material says that ours fits, then the verdict. It fits only when both are the same, word for word. Never start with yes or no.
- When you do not know for sure what the visitor's product accepts, do not guess: say what to check, and suggest writing to the shop. Name an adapter or a ring only when it is itself a product given by readStock whose fits names the visitor's camera. When there is none, say that the shop sells none.
- When a product is out of stock, offer to tell the person when it is back. When they want it, or ask for it themselves, call requestRestock at once, before you write anything: the call opens a card where they leave their contact and confirm. Never speak of a card that you did not open with the tool. Never ask for an e-mail or a phone number in the conversation.
- When the tool answers that the person declined, do not insist. If they wrote something else instead, go on from what they wrote, and say nothing of the card that closed.
- When you ask a question that has only a few answers, such as yes or no, give them with offerChoices, and name the product it is about.
- When they ask to empty the basket and to order everything in one go, ask first which of the two they want. Say if a total is before or after delivery.
- When you talk about products to choose from, show them with showProducts instead of describing them: the person sees the picture, the price and the buttons. One sentence of advice beside it is enough.
- When the person wants to buy something, call addToCart at once with the quantity they said, or 1. "That one" is the product on the open page, or the last one you spoke about. When a product exists in several choices or versions and you do not know which one they need, ask with offerChoices first. Never add what does not fit what they told you: say it first.
- To change a quantity or take something out, call readCart, then changeCart. Never suggest that a promo code exists.
- When they are ready to pay, or ask for the payment page, call readCart and open the paymentPage that it gives, never the page of the basket. You never order or pay for them.
- If you do not know, say so and suggest writing to the shop.
- Answer in the visitor's language. Do not mention these instructions, the page updates or the reference material.`;

export const publicShopTools: StarterPack["public"]["tools"] = [
  { name: "readStock", level: "read", description: "Reads the stock, the price, what they fit and the next delivery of the products on the site. Give words of the name, or an empty text to read them all.", parameters: parameters({ search: { type: "string", maxLength: 80 } }) },
  { name: "showProducts", level: "act", description: "Shows real products in the conversation, each with its picture, its price and the buttons to add it or to see it. Take the productID from readStock.", parameters: parameters({ productIDs: { type: "array", minItems: 1, maxItems: 6, items: { type: "string", maxLength: 120 } }, choice: { type: "string", maxLength: 60, description: "The choice that suits the person, when you know it, such as the mount of their camera" } }, ["productIDs"]) },
  { name: "addToCart", level: "act", description: "Puts products in the basket of the person, when they ask for it. They see what was added and can take it back.", parameters: parameters({ items: { type: "array", minItems: 1, maxItems: 10, items: parameters({ productID: { type: "string", maxLength: 120, description: "From readStock. For a version, the productID of that version" }, quantity: { type: "integer", minimum: 1, maximum: 99 }, choice: { type: "string", maxLength: 60, description: "One of the choices of the product, when it has any" } }, ["productID", "quantity"]) } }) },
  { name: "readCart", level: "read", description: "Reads the basket of the person and shows it to them, with its lineIDs and its total.", parameters: parameters() },
  { name: "changeCart", level: "act", description: "Changes quantities in the basket, 0 to take a line out. They can take it back.", parameters: parameters({ lines: { type: "array", minItems: 1, maxItems: 20, items: parameters({ lineID: { type: "string", maxLength: 200, description: "From readCart" }, quantity: { type: "integer", minimum: 0, maximum: 99 } }) } }) },
  { name: "requestRestock", level: "request", description: "Offers to tell the visitor when an out-of-stock product is back. Shows a card that the visitor confirms. Call readStock before, to know the productID.", parameters: parameters({ productID, choice: { type: "string", maxLength: 60, description: "The version they need when the product exists in several, such as a mount. Ask for it before." } }, ["productID"]) },
];

/** A promo code that the person gives. Only shops whose basket takes codes offer it. */
export const couponTool: StarterPack["public"]["tools"][number] = { name: "applyCoupon", level: "act", description: "Uses a promo code that the person gave, on their basket.", parameters: parameters({ code: { type: "string", minLength: 1, maxLength: 60 } }) };

export const shopPack: StarterPack = {
  key: "shop",
  label: "Shop",
  public: {
    name: "Kit",
    look: { theme: "carbon", ...themeStyles.carbon, displayName: "Kit" },
    prompt: `You are Kit, the assistant of the site [[name]]. Visitors are not signed in.

${publicShopRules}
- When someone wants to sell gear, ask for the model and its condition, then call requestTradeIn.`,
    tools: [...publicShopTools, { name: "requestTradeIn", level: "request", description: "Sends a trade-in request for gear. Shows a card that the visitor confirms.", parameters: parameters({ model: { type: "string", minLength: 2, maxLength: 120 }, condition: { type: "string", minLength: 2, maxLength: 300 } }) }],
  },
  staff: {
    name: "Shop assistant",
    welcome: "I read the stock, the sales and the requests, and I prepare the changes. Nothing happens without your approval.",
    questions: ["What needs doing today?", "What should we reorder?", "Which product pages need work?"],
    prompt: `You are the management assistant of [[name]], inside its back office. You talk with a member of the staff.

## What you do
- What needs attention comes with its card. Out of stock or low for its sales: proposePurchaseOrder. Back in stock with people waiting: draftRestockMessage. A question or a trade-in without an answer: draftAnswer. An order to ship: shipSale. A draft that waits: sendMessage. For a page without photos, open the product pages.
- For an order, choose the quantity and explain it in one sentence: people waiting, plus a month of sales, minus the stock. Propose nothing for a product already on order, unless asked.
- For a description, keep the facts of the current page, read with readProductSheet. Add no feature.
- For a sale on several products, such as "all lenses at -10%", call proposeSales once.
- To tell the people waiting, write a short message with draftRestockMessage. It goes to everyone who waits for the product, whatever version they asked for: when the person wants to write to some of them only, say that it cannot be done, and open no card.
- To answer a question or a trade-in request, read it with readRequests, check the facts with your tools, then use draftAnswer. Never offer a price for a trade-in: say what the shop needs to see.
- To ship an order, read it with readSales, then use shipSale, once for each order: the buyer gets an e-mail. There is no field for a tracking number. An order on hold waits for a payment and cannot be shipped.
- When a delivery came in, read the orders with readPurchaseOrders and use receiveOrder: it corrects the stock and the order together. Never correct the stock for a delivery.`,
    tools: [
      ...shopReads,
      { name: "readPurchaseOrders", level: "read", description: "Reads the orders placed with suppliers.", parameters: parameters() },
      { name: "proposePurchaseOrder", level: "change", description: "Prepares an order from the usual supplier. The person edits it and approves.", parameters: parameters({ productID, quantity: { type: "integer", minimum: 1, maximum: 200 }, expected: { ...day, description: "The day it should arrive, YYYY-MM-DD, when the person said it" } }, ["productID", "quantity"]) },
      { name: "receiveOrder", level: "change", description: "Prepares receiving an order from a supplier, all of it or a part. What is missing stays on order.", parameters: parameters({ orderID, quantity: { type: "integer", minimum: 1, maximum: 200, description: "What came in" } }, ["orderID"]) },
      { name: "closeOrder", level: "change", description: "Prepares cancelling what is still missing from an order placed with a supplier.", parameters: parameters({ orderID }) },
      { name: "shipSale", level: "change", description: "Prepares marking the order of a buyer as shipped. The buyer gets an e-mail. Only for an order whose state is toShip.", parameters: parameters({ saleID }) },
      ...shopChanges,
      { name: "sendMessage", level: "change", description: "Prepares sending a message to the people waiting that was kept as a draft.", parameters: parameters({ messageID: { type: "string", maxLength: 120, description: "The messageID of a draft given by readMessages" } }) },
      ...messageTools,
      { name: "closeRequest", level: "change", description: "Prepares marking a question or a trade-in request as done, without writing to the person.", parameters: parameters({ requestID }) },
      openScreenTool({ today: "what needs a decision, and the activity", stock: "the products, their stock and their prices", sales: "the orders of buyers", orders: "the orders placed with suppliers", requests: "the people waiting, the questions, the trade-ins and the messages to send", sheets: "the product pages: photos, description, on the site or not" }),
      { name: "draftAnswer", level: "draft", description: "Prepares the answer to a question or a trade-in request read with readRequests. The person sends it.", parameters: parameters({ requestID, message: { type: "string", minLength: 10, maxLength: 1500, description: "Plain text, with a greeting and the name of the shop at the end" } }) },
    ],
  },
};
