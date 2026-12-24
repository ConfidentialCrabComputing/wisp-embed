import { z } from "zod";
import { BusinessRefusal, rows } from "../node/business.js";
import type { Cell, Collections } from "../node/business.js";
import type { Engine, EngineState } from "../node/engine.js";
import { Unconfirmed } from "../node/shopLink.js";
import type { ShopLink } from "../node/shopLink.js";
import { f8Business } from "./f8.js";
import { spokenDate } from "../node/business.js";
import { euros } from "./f8Prices.js";
import { pictureTexts } from "./f8Products.js";
import type { Message, PurchaseOrder, Sale, ShopProduct, ShopRequest } from "./f8.js";

const freshMs = 700;
const shopCall = "shop";
const timeoutMs = 15_000;
const importMs = 90_000;
const bridgeKey = "local-example";

const syncedSchema = z.object({ stock: z.number(), regular: z.number(), sale: z.number().nullable(), starts: z.string().nullable(), ends: z.string().nullable(), published: z.boolean(), description: z.string() });
const shopSchema = z.object({
  linked: z.boolean(),
  products: z.array(
    syncedSchema.extend({ productID: z.string(), name: z.string(), short: z.string(), shelf: z.string(), specs: z.array(z.string()), counted: z.boolean(), lowest: z.number(), lowestSince: z.string().nullable(), sold: z.number(), hidden: z.boolean(), changedBy: z.string(), images: z.array(z.object({ address: z.string(), text: z.string() })) }),
  ),
  requests: z.array(z.object({ requestID: z.string(), productID: z.string(), choice: z.string(), contact: z.string(), at: z.string() })),
  messages: z.array(z.object({ messageID: z.string(), productID: z.string(), price: z.number(), kind: z.enum(["back", "date"]), body: z.string(), recipients: z.number() })),
  sales: z.array(z.object({ saleID: z.string(), reference: z.string(), title: z.string(), total: z.number(), customer: z.string(), contact: z.string(), address: z.string(), at: z.string(), state: z.enum(["toShip", "onHold", "shipped"]) })),
  operations: z.array(z.string()),
  deliveries: z.array(z.object({ deliveryID: z.string(), product: z.string(), body: z.string(), sent: z.number(), failed: z.number(), toCall: z.number() })),
  calls: z.array(z.object({ requestID: z.string(), product: z.string(), body: z.string(), contact: z.string(), at: z.string() })),
});

type Shop = z.infer<typeof shopSchema>;
type Synced = z.infer<typeof syncedSchema>;

const syncedNames = Object.keys(syncedSchema.shape) as (keyof Synced)[];
const pricing: (keyof Synced)[] = ["regular", "sale", "starts", "ends"];
const ownPicture = /\/(f8[A-Z][a-z]+)[-.\d]/;
const reconnectMs = 4000;

function syncedOf(source: Synced | ShopProduct): Synced {
  return Object.fromEntries(syncedNames.map((name) => [name, source[name]])) as Synced;
}

function amountOrNone(amount: number | null): string {
  if (amount === null) {
    return "none";
  }
  return euros(amount);
}

const visibility = new Map([[true, "online"], [false, "draft"]]);

const flat = (text: string) => text.replaceAll(/\s+/g, " ").trim();

function newsOf(name: string, before: Synced, after: Synced): string[] {
  const lines: string[] = [];
  if (before.stock !== after.stock) {
    lines.push(`Stock of ${name}: ${before.stock} → ${after.stock}`);
  }
  if (before.regular !== after.regular) {
    lines.push(`Price of ${name}: ${euros(before.regular)} → ${euros(after.regular)}`);
  }
  if ([before.sale, before.starts, before.ends].join() !== [after.sale, after.starts, after.ends].join()) {
    let line = `Sale price of ${name}: ${amountOrNone(before.sale)} → ${amountOrNone(after.sale)}`;
    if (before.sale === after.sale) {
      line = `Sale of ${name}: new dates`;
    }
    if (after.ends) {
      line += `, until ${spokenDate(after.ends, { day: "numeric", month: "long" })}`;
    }
    lines.push(line);
  }
  if (before.published !== after.published) {
    lines.push(`${name}: ${visibility.get(after.published) ?? ""}`);
  }
  if (flat(before.description) !== flat(after.description)) {
    lines.push(`Description of ${name} changed`);
  }
  return lines;
}

/* A picture that came from F/8 Supply keeps its short name, so that both sites show the same file. */
function picturesOf(item: Shop["products"][number]): Pick<ShopProduct, "picture" | "gallery" | "pictureTexts"> {
  const names = item.images.map(({ address }) => ownPicture.exec(address)?.[1] ?? address);
  const [picture = "", ...gallery] = names;
  return { picture, gallery, pictureTexts: item.images.map(({ text }, index) => pictureTexts[names[index] ?? ""] ?? text) };
}

function newProduct(item: Shop["products"][number]): ShopProduct {
  return { ...syncedOf(item), recordID: item.productID, version: 1, name: item.name, short: item.short, shelf: item.shelf, lowest: item.lowest, lowestSince: item.lowestSince, condition: "New", counted: item.counted, arrival: null, cost: 0, supplier: "", sold: item.sold, hidden: item.hidden, ...picturesOf(item), alt: item.name, fits: "", specs: item.specs };
}

const orderFacts = ({ title, total, customer, address, state }: Pick<Sale, "title" | "total" | "customer" | "address" | "state">) => [title, total, customer, address, state];

/** Whether F/8 Supply sends this message itself: an answer to a visitor. The shop sends the ones about its orders and its stock. */
export const isAnswer = (message: object) => String((message as { about?: unknown }).about).startsWith("requests/");

/* Makes the data here equal to the shop. A record gets a new version only when something that staff can change is different, so a figure that moves by itself never makes a card out of date. */
function take(data: Collections, shop: Shop): (string | { title: string; author: string })[] {
  const news: (string | { title: string; author: string })[] = [];
  const kept = new Map(rows<ShopProduct>(data, "products").map((item) => [item.recordID, item]));
  data.products = shop.products.map((item) => {
    const record = kept.get(item.productID);
    if (!record) {
      news.push(`New product: ${item.name}`);
      return newProduct(item);
    }
    const lines = newsOf(item.name, syncedOf(record), syncedOf(item));
    Object.assign(record, syncedOf(item), picturesOf(item), { name: item.name, short: item.short, shelf: item.shelf, specs: item.specs, counted: item.counted, lowest: item.lowest, lowestSince: item.lowestSince, sold: item.sold, hidden: item.hidden });
    if (lines.length > 0) {
      record.version += 1;
    }
    news.push(...lines.map((title) => ({ title, author: item.changedBy })));
    return record;
  });
  const versions = new Map([...rows(data, "requests"), ...rows(data, "messages")].map((record) => [record.recordID, record.version]));
  const version = (recordID: string) => versions.get(recordID) ?? 1;
  data.requests = [
    ...shop.requests.map((entry): ShopRequest => ({ recordID: entry.requestID, version: version(entry.requestID), kind: "restock", productID: entry.productID, message: "", choice: entry.choice, contact: entry.contact, at: entry.at, state: "open" })),
    ...rows<ShopRequest>(data, "requests").filter((entry) => entry.kind !== "restock"),
  ];
  data.messages = [
    ...shop.messages.map((entry): Message => ({ recordID: entry.messageID, version: version(entry.messageID), productID: entry.productID, price: entry.price, kind: entry.kind, body: entry.body, recipients: entry.recipients, state: "draft" })),
    ...rows<Message>(data, "messages").filter((entry) => entry.state === "sent"),
  ];
  const orders = new Map(rows<Sale>(data, "sales").map((sale) => [sale.recordID, sale]));
  const known = new Set(shop.sales.map((sale) => sale.saleID));
  const alone = rows<Sale>(data, "sales").filter((sale) => sale.lines.length > 0 && !known.has(sale.recordID));
  data.sales = shop.sales.map(({ saleID, ...entry }): Sale => {
    const old = orders.get(saleID);
    const same = old && JSON.stringify(orderFacts(old)) === JSON.stringify(orderFacts(entry));
    return { ...entry, recordID: saleID, version: (old?.version ?? 0) + Number(!same), lines: [], delivery: 0 };
  });
  data.sales.push(...alone);
  const seen = new Set(rows(data, "deliveries").map((entry) => entry.recordID));
  for (const { product, sent, failed, toCall } of shop.deliveries.filter((entry) => !seen.has(entry.deliveryID))) {
    news.push(`Message about ${product}: e-mails sent ${sent}, calls to make ${toCall}, not sent ${failed}`);
  }
  data.outbox = [
    ...shop.calls.map((entry) => ({ recordID: entry.requestID, version: 1, contact: entry.contact, subject: `${entry.product} is back in stock`, body: entry.body, at: entry.at, about: shopCall, aboutVersion: 0, state: "toCall" })),
    ...rows(data, "outbox").filter((message) => (message.state !== "toSend" || isAnswer(message)) && message.about !== shopCall),
  ];
  data.deliveries = shop.deliveries.map(({ deliveryID }) => ({ recordID: deliveryID, version: 1 }));
  return news;
}

interface OrderLine {
  productID: string;
  mount: string;
  quantity: number;
  price: number;
}

const linesOf = (sale: Sale) => sale.lines.map((line) => JSON.parse(line) as OrderLine);

const ordersOnWay = (data: Collections, productID: string) =>
  rows<PurchaseOrder>(data, "orders")
    .filter((order) => order.productID === productID && order.state === "ordered")
    .map((order) => ({ quantity: order.quantity - order.received, expected: order.expected }));

/* The supplier orders that changed, by product, so that the other back office knows what is on its way. */
function supplierOrders(before: Collections, after: Collections) {
  return rows(after, "products")
    .map(({ recordID }) => ({ productID: recordID, was: ordersOnWay(before, recordID), orders: ordersOnWay(after, recordID) }))
    .filter(({ was, orders }) => JSON.stringify(was) !== JSON.stringify(orders))
    .map(({ productID, orders }) => ({ productID, orders }));
}

/* What one change here means for the shop. An order takes its own products from the stock there, so that stock is not written twice. */
function changesOf(before: Collections, after: Collections) {
  const added = <T extends { recordID: string }>(collection: string, from: Collections, to: Collections) => {
    const known = new Set(rows(from, collection).map((record) => record.recordID));
    return (rows(to, collection) as unknown as T[]).filter((record) => !known.has(record.recordID));
  };
  const orders = added<Sale>("sales", before, after);
  const ordered = new Set(orders.flatMap((sale) => linesOf(sale).map((line) => line.productID)));
  const products = rows<ShopProduct>(after, "products").flatMap((record) => {
    const old = rows<ShopProduct>(before, "products").find((item) => item.recordID === record.recordID);
    const changed = syncedNames.filter((name) => old && old[name] !== record[name] && !(name === "stock" && ordered.has(record.recordID)));
    if (!old || changed.length === 0) {
      return [];
    }
    let depends = changed;
    if (changed.some((name) => pricing.includes(name))) {
      depends = [...new Set([...changed, ...pricing])];
    }
    const pick = (item: ShopProduct) => Object.fromEntries(depends.map((name): [string, Cell] => [name, item[name]]));
    return [{ productID: record.recordID, before: pick(old), after: pick(record) }];
  });
  const old = (collection: string, recordID: string) => rows(before, collection).find((record) => record.recordID === recordID);
  return {
    products,
    requests: added<ShopRequest>("requests", before, after).filter((entry) => entry.kind === "restock").map((entry) => ({ requestID: entry.recordID, productID: entry.productID, choice: entry.choice, contact: entry.contact })),
    drafts: added<Message>("messages", before, after).map((entry) => ({ messageID: entry.recordID, productID: entry.productID, price: entry.price, kind: entry.kind, body: entry.body, recipients: entry.recipients })),
    droppedDrafts: added<Message>("messages", after, before).map((entry) => entry.recordID),
    sent: rows<Message>(after, "messages").filter((entry) => entry.state === "sent" && old("messages", entry.recordID)?.state !== "sent").map((entry) => entry.recordID),
    orders: orders.map((sale) => ({ saleID: sale.recordID, lines: linesOf(sale), customer: sale.customer, contact: sale.contact, address: sale.address, delivery: sale.delivery, total: sale.total, late: false })),
    onOrder: supplierOrders(before, after),
    called: rows(after, "outbox").filter((message) => message.about === shopCall && message.state === "called").map((message) => message.recordID),
    shipped: rows<Sale>(after, "sales").filter((sale) => sale.state === "shipped" && old("sales", sale.recordID)?.state === "toShip").map((sale) => ({ saleID: sale.recordID, title: sale.title, total: sale.total, customer: sale.customer, address: sale.address })),
  };
}

/* The stock here is already less by the orders taken before the shop was seen. They are sent right after, and take it there. */
function catalogue(seeded: Collections): object {
  const alone = rows<Sale>(seeded, "sales").flatMap(linesOf);
  const taken = (productID: string) => alone.filter((line) => line.productID === productID).reduce((sum, line) => sum + line.quantity, 0);
  return {
    products: rows<ShopProduct>(seeded, "products").map(({ recordID, ...item }) => ({ ...item, productID: recordID, stock: item.stock + taken(recordID), onOrder: ordersOnWay(seeded, recordID) })),
    requests: rows<ShopRequest>(seeded, "requests").filter((entry) => entry.kind === "restock").map((entry) => ({ requestID: entry.recordID, productID: entry.productID, choice: entry.choice, contact: entry.contact })),
  };
}

/** A change that was sent to the shop, until its outcome is known. after is missing while the change is still being made here. */
export interface PendingChange {
  operationID: string;
  before: EngineState;
  after?: EngineState;
}

/** What must outlive a restart: whether the two were tied, and the change whose outcome is not known. */
export interface LinkMemory {
  before: boolean;
  remember: () => void;
  pending?: PendingChange;
  keep: (pending: PendingChange | undefined) => void;
}

/*
 * Ties F/8 Supply to the local WooCommerce shop, which holds the products,
 * the prices, the stock, the people waiting, the messages and the orders.
 * Suppliers, costs, trade-ins and questions exist here only. Changes run one
 * after the other: read the shop, change here, write there, and take the
 * change back when the shop refuses it. Each write has an ID that the shop
 * keeps with what it did, so when an answer is lost, the next read tells
 * whether the change was made, and it is then kept here too. Until the shop
 * was seen once, F/8 Supply lives on its own data, and brings it along when
 * they meet. After that, while the shop is away, nothing can change.
 */
export async function linkShop(engine: Engine, address: string, memory: LinkMemory): Promise<ShopLink> {
  const call = async (method: "GET" | "POST", path: string, body?: object): Promise<Shop> => {
    let limit = timeoutMs;
    if (path === "catalogue") {
      limit = importMs;
    }
    const answer = await fetch(`${address}/wp-json/wispBridge/v1/${path}`, { method, headers: { "x-wisp-bridge": bridgeKey, "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(limit) });
    if (answer.status === 409) {
      throw new BusinessRefusal("The shop changed at the same moment, so nothing was done. Look at it and try again.");
    }
    if (!answer.ok) {
      throw new Error(`The shop answered ${answer.status}`);
    }
    return shopSchema.parse(await answer.json());
  };
  let taken = "";
  let readAt = 0;
  let triedAt = 0;
  let connected = false;
  let tied = memory.before;
  let confirmedID = "";
  let unsure = memory.pending;
  if (unsure) {
    engine.restore(unsure.before);
  }
  const merge = (shop: Shop) => {
    if (unsure) {
      if (unsure.after && shop.operations.includes(unsure.operationID)) {
        engine.restore(unsure.after);
        confirmedID = unsure.operationID;
        taken = "";
      }
      unsure = undefined;
      memory.keep(undefined);
    }
    const written = JSON.stringify({ ...shop, operations: [] });
    readAt = Date.now();
    if (written !== taken) {
      engine.merge("WooCommerce", (data) => take(data, shop));
      taken = written;
    }
  };
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work);
    last = next.catch(() => undefined);
    return next;
  };
  /* Orders taken before the shop was seen go to it once, at the price that was agreed. One that the shop cannot serve stays here, for a person to settle. */
  const bringOrders = async () => {
    for (const sale of rows<Sale>(engine.data(), "sales").filter((entry) => entry.lines.length > 0)) {
      const nothing = { products: [], requests: [], drafts: [], droppedDrafts: [], sent: [], called: [], shipped: [], onOrder: [] };
      const order = { saleID: sale.recordID, lines: linesOf(sale), customer: sale.customer, contact: sale.contact, address: sale.address, delivery: sale.delivery, total: sale.total, late: true };
      try {
        merge(await call("POST", "changes", { ...nothing, orders: [order], operationID: crypto.randomUUID(), author: "F/8 Supply", title: `Order taken before the shop was tied: ${sale.title}` }));
      } catch (error) {
        if (!(error instanceof BusinessRefusal)) {
          throw error;
        }
        engine.merge("WooCommerce", () => [`This order could not go to the shop, check its stock: ${sale.title}, ${sale.customer}`]);
      }
    }
  };
  const read = async () => {
    triedAt = Date.now();
    try {
      let shop = await call("GET", "shop");
      if (!shop.linked) {
        shop = await call("POST", "catalogue", { ...catalogue(engine.data()), reset: false });
      }
      connected = true;
      merge(shop);
      if (!tied) {
        await bringOrders();
        tied = true;
        memory.remember();
      }
    } catch (error) {
      connected = false;
      throw error;
    }
  };
  await read().catch(() => undefined);
  const write = async (before: EngineState, author: string, operationID: string) => {
    const after = engine.snapshot();
    const changes = changesOf(before.data, after.data);
    if (Object.values(changes).every((entries) => entries.length === 0)) {
      memory.keep(undefined);
      return;
    }
    memory.keep({ operationID, before, after });
    let title = "";
    if (after.log[0]?.entryID !== before.log[0]?.entryID) {
      title = after.log[0]?.title ?? "";
    }
    try {
      const shop = await call("POST", "changes", { ...changes, operationID, author, title });
      taken = "";
      memory.keep(undefined);
      merge(shop);
    } catch (error) {
      engine.restore(before);
      taken = "";
      if (error instanceof BusinessRefusal) {
        memory.keep(undefined);
        await read().catch(() => undefined);
        throw error;
      }
      unsure = { operationID, before, after };
      await read().catch(() => undefined);
      if (confirmedID !== operationID) {
        throw new Unconfirmed("The shop did not confirm. Try again: nothing is done twice.");
      }
    }
  };
  /* The shop sends its own messages, so those that this change would send alone are dropped. */
  const leaveMessages = (before: EngineState) => {
    const known = new Set(rows(before.data, "outbox").map((message) => message.recordID));
    const isKept = (message: { recordID: string }) => known.has(message.recordID) || isAnswer(message);
    if (!rows(engine.data(), "outbox").every(isKept)) {
      engine.merge("WooCommerce", (data) => {
        data.outbox = rows(data, "outbox").filter(isKept);
        return [];
      });
    }
  };
  const due = () => (connected && Date.now() - readAt >= freshMs) || (!connected && Date.now() - triedAt >= reconnectMs);
  return {
    tied: () => tied,
    connected: () => connected,
    refresh: async () => {
      await last;
      if (due()) {
        await inTurn(async () => {
          if (due()) {
            await read();
          }
        }).catch(() => undefined);
      }
    },
    change: (author, work) =>
      inTurn(async () => {
        try {
          await read();
        } catch {
          if (!tied) {
            return work();
          }
          throw new Unconfirmed("The WooCommerce shop does not answer, so nothing changed. Try again in a moment.");
        }
        const before = engine.snapshot();
        const operationID = crypto.randomUUID();
        memory.keep({ operationID, before });
        let result;
        try {
          result = work();
        } catch (error) {
          memory.keep(undefined);
          throw error;
        }
        leaveMessages(before);
        await write(before, author, operationID);
        return result;
      }),
    reset: () =>
      inTurn(async () => {
        if (!tied) {
          engine.reset();
          return;
        }
        const shop = await call("POST", "catalogue", { ...catalogue(f8Business.seed(new Date())), reset: true });
        engine.reset();
        taken = "";
        merge(shop);
      }),
  };
}
