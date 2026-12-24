import { pageSnapshot } from "../shared/messages.js";
import type { PageSnapshot } from "../shared/messages.js";

const privatePath = /(^|\/)(cart|basket|checkout|account|my-account|login|signin|orders?|panier|commande|mon-compte|compte|connexion)(\/|$)/i;
const privateBody = "body.woocommerce-cart, body.woocommerce-checkout, body.woocommerce-account, body.logged-in.wp-admin";
const skipped =
  "script,style,noscript,template,svg,iframe,object,form,input,textarea,select,button,nav,dialog,[hidden],[aria-hidden='true'],[contenteditable],[data-wisp-ignore],[data-wisp-widget],.widget_shopping_cart,.mini-cart,.woocommerce-mini-cart,.wc-block-mini-cart,.cart-drawer";
const pageChrome = "header,footer,aside";
const blocks = new Set(["ADDRESS", "ARTICLE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT", "FIGCAPTION", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "MAIN", "OL", "P", "PRE", "SECTION", "TABLE", "TR", "UL", "BR"]);
const productFields = ["name", "description", "sku", "mpn", "gtin13", "brand", "model", "color", "size", "material", "category", "additionalProperty", "offers", "aggregateRating", "isCompatibleWith", "weight", "width", "height", "depth"];
const enoughText = 25_000;

type JSONObject = Record<string, unknown>;

function isObject(value: unknown): value is JSONObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProduct(node: JSONObject): boolean {
  return [node["@type"]].flat().some((type) => type === "Product" || type === "ProductGroup");
}

function productsIn(value: unknown): JSONObject[] {
  if (Array.isArray(value)) {
    return value.flatMap(productsIn);
  }
  if (!isObject(value)) {
    return [];
  }
  if (isProduct(value)) {
    return [Object.fromEntries(productFields.filter((field) => field in value).map((field) => [field, value[field]]))];
  }
  return productsIn(value["@graph"] ?? value.mainEntity);
}

function structuredProducts(): string {
  const products = [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap((script) => {
    try {
      return productsIn(JSON.parse(script.textContent));
    } catch {
      return [];
    }
  });
  if (products.length === 0) {
    return "";
  }
  return JSON.stringify(products.slice(0, 3));
}

function metaContent(selector: string): string {
  return document.querySelector(selector)?.getAttribute("content")?.trim() ?? "";
}

function readingRoot(selector: string): Element | null {
  if (selector !== "") {
    try {
      return document.querySelector(selector);
    } catch {
      return null;
    }
  }
  return document.querySelector("main, [role='main'], article") ?? document.body;
}

function textOf(root: Element): string {
  let text = "";
  let excluded = skipped;
  if (root === document.body) {
    excluded = `${skipped},${pageChrome}`;
  }
  const visit = (node: Node): void => {
    if (text.length > enoughText) {
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.nodeValue?.replace(/\s+/g, " ") ?? "";
      return;
    }
    if (!(node instanceof Element) || node.matches(excluded)) {
      return;
    }
    const isBlock = blocks.has(node.tagName);
    if (isBlock) {
      text += "\n";
    }
    node.childNodes.forEach(visit);
    if (node.tagName === "TD" || node.tagName === "TH") {
      text += " | ";
    }
    if (isBlock) {
      text += "\n";
    }
  };
  visit(root);
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

/** A cart, checkout, account or sign-in page. */
export function isPrivatePage(): boolean {
  return privatePath.test(location.pathname) || document.querySelector(privateBody) !== null;
}

/*
 * What the assistant may read of the page: its title, path without query,
 * description, schema.org products and the text of one zone. Forms, buttons,
 * navigation, mini carts and anything marked data-wisp-ignore are left out,
 * and a cart, checkout, account or sign-in page is not read at all.
 */
export function readPage(selector: string): PageSnapshot | null {
  if (isPrivatePage()) {
    return null;
  }
  const root = readingRoot(selector);
  let text = "";
  if (root && !root.closest("form,[data-wisp-ignore]")) {
    text = textOf(root);
  }
  return pageSnapshot({
    title: document.title,
    path: location.pathname,
    description: metaContent('meta[name="description"]') || metaContent('meta[property="og:description"]'),
    products: structuredProducts(),
    text,
  });
}
