import { publicRoutes } from "../connectorRoutes.js";
import type { Locale, RequestCard } from "../contract.js";
import { connectorCart, wooCommerceCart } from "./cart.js";
import type { Cart } from "./cart.js";
import { shopTools } from "./shopTools.js";
import type { Goods, SiteTool } from "./shopTools.js";

interface SiteWindow {
  /** The basket of a shop that is not WooCommerce, given by its own script. */
  wispCart?: Cart;
  /** The events of a PrestaShop theme. */
  prestashop?: { emit?: (name: string, detail: object) => void };
  Wisp?: { registerTool?: (name: string, tool: SiteTool) => void; remove?: () => void };
}

const script = document.currentScript;
const base = script?.dataset.base ?? "";
const reads = (script?.dataset.reads ?? "").split(" ").filter(Boolean);
const requests = (script?.dataset.requests ?? "").split(" ").filter(Boolean);
const followed = new Set((script?.dataset.follows ?? "").split(" "));
const storageKey = `wispSent-${base}`;
const checkMs = 60_000;

async function call(path: string, body: object): Promise<unknown> {
  const answer = await fetch(`${base}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, credentials: "omit", body: JSON.stringify(body) });
  const answered = (await answer.json()) as { error?: string; message?: string };
  if (!answer.ok) {
    throw new Error(answered.message ?? answered.error ?? "The site refused.");
  }
  return answered;
}

const read = (name: string, args: object) => call(`${publicRoutes.tools}/${name}`, { arguments: args });

async function goodsOf(productIDs: string[]): Promise<Goods[]> {
  const { products } = (await read("readStock", { search: "", productIDs })) as { products: Goods[] };
  return productIDs.flatMap((productID) => products.filter((goods) => goods.productID === productID));
}

function cartOf(): Cart | undefined {
  if (script?.dataset.cart === "woocommerce") {
    const { store = "", nonce = "", cartPage = "", checkoutPage = "" } = script.dataset;
    return wooCommerceCart({ address: store, nonce, cartPage, checkoutPage });
  }
  if (script?.dataset.cart === "connector") {
    return connectorCart(base, () => (window as unknown as SiteWindow).prestashop?.emit?.("updateCart", { reason: {}, resp: {} }));
  }
  return (window as unknown as SiteWindow).wispCart;
}

/* The model reads facts, and pictures are for people. */
function withoutPictures(answer: unknown): unknown {
  const { products } = answer as { products?: Goods[] };
  return (products && { products: products.map(({ image: _image, ...goods }) => goods) }) ?? answer;
}

/* The ID of the last request of this browser proves that a change or a cancellation comes from the person who asked. */
function previousID(name: string): string {
  if (!followed.has(name)) {
    return "";
  }
  return localStorage.getItem(storageKey) ?? "";
}

const later = {
  en: { change: "Change my request", changeSay: "I want to change my request.", cancel: "Cancel my request", cancelSay: "I want to cancel my request." },
  fr: { change: "Changer ma demande", changeSay: "Je veux changer ma demande.", cancel: "Annuler ma demande", cancelSay: "Je veux annuler ma demande." },
};

/* What a person can still do about a request that they just sent, when the site can follow it. */
function offersAfter(name: string, locale: Locale): unknown {
  if (!followed.has(name) || !name.startsWith("request")) {
    return undefined;
  }
  const words = later[locale];
  return { items: [], buttons: [{ label: words.change, say: words.changeSay }, { label: words.cancel, say: words.cancelSay }] };
}

/* A site that was disconnected stops at once on the pages that are open too. */
async function watch(): Promise<void> {
  if (document.visibilityState !== "visible") {
    return;
  }
  try {
    const answer = await fetch(`${base}/${publicRoutes.alive}`, { credentials: "omit", cache: "no-store" });
    if (answer.status === 410) {
      (window as unknown as SiteWindow).Wisp?.remove?.();
    }
  } catch {
    return;
  }
}

/*
 * Gives the public Assistant the tools of this site's connector, and those of
 * its basket when it has one. A read runs at once. A request first gets its card from the back office and runs only
 * after the End User confirms it in the panel; one ID per confirmation keeps
 * a retry from sending it twice.
 */
function register(): boolean {
  const add = (window as unknown as SiteWindow).Wisp?.registerTool;
  if (!add) {
    return false;
  }
  for (const name of reads) {
    add(name, { run: async (args) => withoutPictures(await read(name, args)) });
  }
  const cart = cartOf();
  if (cart) {
    Object.entries(shopTools(cart, goodsOf, requests.includes("requestRestock"))).forEach(([name, tool]) => add(name, tool));
  }
  for (const name of requests) {
    add(name, {
      card: async (args, { locale }) => (await call(`${publicRoutes.cards}/${name}`, { arguments: args, locale, previousID: previousID(name) })) as RequestCard,
      run: async (args, { contact, locale }) => {
        const requestID = crypto.randomUUID();
        const former = previousID(name);
        const body: Record<string, unknown> = { requestID, tool: name, arguments: args, contact, locale };
        if (former) {
          body.previousID = former;
        }
        const done = await call(publicRoutes.requests, body);
        if (followed.has(name)) {
          localStorage.setItem(storageKey, requestID);
        }
        return done;
      },
      view: (_result, { locale }) => offersAfter(name, locale),
    });
  }
  document.addEventListener("visibilitychange", () => void watch());
  setInterval(() => void watch(), checkMs);
  return true;
}

if (!register()) {
  window.addEventListener("load", register, { once: true });
}
