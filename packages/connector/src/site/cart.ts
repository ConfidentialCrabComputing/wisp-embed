export interface CartLine {
  lineID: string;
  productID: string;
  name: string;
  choice: string;
  quantity: number;
  total: string;
  image?: string;
}

export interface CartState {
  lines: CartLine[];
  total: string;
  cartPage: string;
  checkoutPage: string;
}

/** The basket of a shop, as its own pages use it. choice is the version of a product that exists in several, else empty. */
export interface Cart {
  read: () => Promise<CartState>;
  add: (productID: string, quantity: number, choice: string) => Promise<void>;
  /** 0 takes the line out. */
  set: (lineID: string, quantity: number) => Promise<void>;
  coupon?: (code: string) => Promise<void>;
}

interface StorePrices {
  currency_minor_unit: number;
  currency_prefix: string;
  currency_suffix: string;
}

interface StoreCart {
  items: { key: string; id: number; name: string; quantity: number; images: { thumbnail: string }[]; variation: { value: string }[]; item_data: { value: string }[]; totals: StorePrices & { line_total: string; line_total_tax: string } }[];
  totals: StorePrices & { total_price: string };
}

export interface StoreSettings {
  address: string;
  /** Proves to WordPress that a signed-in buyer is on the page; empty for everyone else. */
  nonce: string;
  cartPage: string;
  checkoutPage: string;
}

const plainText = (html: string) => new DOMParser().parseFromString(html, "text/html").body.textContent?.trim() ?? "";

function amount(minor: number, { currency_minor_unit: digits, currency_prefix: prefix, currency_suffix: suffix }: StorePrices): string {
  return plainText(`${prefix}${(minor / 10 ** digits).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}${suffix}`);
}

/*
 * The basket of WooCommerce, through the Store API that its own blocks use.
 * The shop checks the stock, the versions and the prices. The page is then
 * told, so that the basket in its header and on its own page follow.
 */
export function wooCommerceCart({ address, nonce, cartPage, checkoutPage }: StoreSettings): Cart {
  let proof = "";
  const call = async (path: string, body?: object): Promise<StoreCart> => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (nonce) {
      headers["x-wp-nonce"] = nonce;
    }
    if (body) {
      headers.nonce = proof;
    }
    const answer = await fetch(`${address}/${path}`, { method: ["GET", "POST"][Number(body !== undefined)], headers, credentials: "same-origin", cache: "no-store", body: body && JSON.stringify(body) });
    proof = answer.headers.get("nonce") ?? proof;
    const answered = (await answer.json()) as StoreCart & { message?: string };
    if (!answer.ok) {
      throw new Error(plainText(answered.message ?? "The shop refused."));
    }
    return answered;
  };
  const change = async (path: string, body: object) => {
    if (!proof) {
      await call("cart");
    }
    await call(path, body);
    document.body.dispatchEvent(new CustomEvent("wc-blocks_added_to_cart", { bubbles: true, detail: { preserveCartData: false } }));
    (window as unknown as { jQuery?: (target: unknown) => { trigger: (name: string) => void } }).jQuery?.(document.body).trigger("wc_fragment_refresh");
  };
  return {
    read: async () => {
      const cart = await call("cart");
      return {
        lines: cart.items.map((item) => ({
          lineID: item.key,
          productID: String(item.id),
          name: plainText(item.name),
          choice: [...item.variation, ...item.item_data].map((entry) => plainText(entry.value)).join(", "),
          quantity: item.quantity,
          total: amount(Number(item.totals.line_total) + Number(item.totals.line_total_tax), item.totals),
          image: item.images[0]?.thumbnail,
        })),
        total: amount(Number(cart.totals.total_price), cart.totals),
        cartPage,
        checkoutPage,
      };
    },
    add: (productID, quantity, choice) => change(`cart/add-item?wispChoice=${encodeURIComponent(choice)}`, { id: Number(productID), quantity }),
    set: (lineID, quantity) => {
      if (quantity === 0) {
        return change("cart/remove-item", { key: lineID });
      }
      return change("cart/update-item", { key: lineID, quantity });
    },
    coupon: (code) => change("cart/apply-coupon", { code }),
  };
}

/*
 * The basket of a shop whose connector serves it, in the shape of
 * CartState. The connector uses the session of the visitor, and changed
 * tells the page, so that the basket in its header follows.
 */
export function connectorCart(base: string, changed: () => void): Cart {
  const call = async (path: string, body: object = {}): Promise<CartState> => {
    const answer = await fetch(`${base}/cart/${path}`, { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", cache: "no-store", body: JSON.stringify(body) });
    const answered = (await answer.json()) as CartState & { error?: string };
    if (!answer.ok) {
      throw new Error(answered.error ?? "The shop refused.");
    }
    return answered;
  };
  const change = async (path: string, body: object) => {
    await call(path, body);
    changed();
  };
  return {
    read: () => call("read"),
    add: (productID, quantity) => change("add", { productID, quantity }),
    set: (lineID, quantity) => change("set", { lineID, quantity }),
    coupon: (code) => change("coupon", { code }),
  };
}
