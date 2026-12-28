import type { Locale } from "../contract.js";
import type { Cart, CartState } from "./cart.js";

type Arguments = Record<string, unknown>;

interface Button {
  label: string;
  say?: string;
  tool?: string;
  args?: Arguments;
}

export interface SiteTool {
  card?: (args: Arguments, given: { locale: Locale }) => unknown;
  run: (args: Arguments, given: { contact: string; locale: Locale }) => unknown;
  view?: (result: unknown, given: { args: Arguments; locale: Locale }) => unknown;
}

/** One product as the shop gives it to its visitors. versions have their own ID, choices are only told to the shop. */
export interface Goods {
  productID: string;
  name: string;
  fits?: string;
  choices?: string[];
  versions?: { productID: string; name: string; price: string; inStock: boolean }[];
  price: string;
  regularPrice?: string;
  onSale: boolean;
  inStock: boolean;
  availability: string;
  page: string;
  image?: string;
}

interface Wanted {
  productID: string;
  quantity?: number;
  choice?: string;
}

interface Change {
  before: CartState;
  after: CartState;
}

const texts = {
  en: { add: "Add to basket", addAs: "Add in {choice}", see: "See it", tell: "Tell me when it is back", tellSay: "Tell me when {name} is back", added: "Added to your basket", changed: "Your basket is up to date", restored: "Your basket is as it was", basket: "Your basket", empty: "Your basket is empty", open: "See the basket", pay: "Go to the payment page", undo: "Undo", total: "Total: {total}" },
  fr: { add: "Ajouter au panier", addAs: "Ajouter en {choice}", see: "Voir", tell: "Me prévenir du retour", tellSay: "Préviens-moi quand {name} revient", added: "Ajouté à votre panier", changed: "Votre panier est à jour", restored: "Votre panier est comme avant", basket: "Votre panier", empty: "Votre panier est vide", open: "Voir le panier", pay: "Aller à la page de paiement", undo: "Revenir en arrière", total: "Total : {total}" },
};

const mostShown = 6;
const named = (line: { name: string; choice: string }) => [line.name, line.choice].filter(Boolean).join(", ");
const forModel = ({ lines, total, checkoutPage }: CartState) => ({ paymentPage: checkoutPage, lines: lines.map(({ lineID, productID, name, choice, quantity, total: price }) => ({ lineID, productID, name, choice, quantity, total: price })), total });

function buttonsOf(goods: Goods, locale: Locale, known: string, canTell: boolean): Button[] {
  const words = texts[locale];
  const see = { label: words.see, tool: "openPage", args: { page: goods.page } };
  if (!goods.inStock && !canTell) {
    return [see];
  }
  if (!goods.inStock) {
    return [{ label: words.tell, say: words.tellSay.replace("{name}", () => goods.name) }, see];
  }
  const adding = (label: string, productID: string, choice = "") => ({ label, tool: "addToCart", args: { items: [{ productID, quantity: 1, choice }] } });
  if (goods.choices?.includes(known)) {
    return [adding(words.addAs.replace("{choice}", () => known), goods.productID, known), see];
  }
  const versions = (goods.versions ?? []).filter((version) => version.inStock);
  const choices = [...versions.map((version) => adding(words.addAs.replace("{choice}", () => version.name), version.productID)), ...(goods.choices ?? []).map((choice) => adding(words.addAs.replace("{choice}", () => choice), goods.productID, choice))];
  if (choices.length > 3) {
    return [see];
  }
  if (choices.length > 0) {
    return [...choices, see];
  }
  return [adding(words.add, goods.productID), see];
}

function stockOf({ inStock, availability }: Goods, locale: Locale): string {
  if (locale === "en") {
    return availability;
  }
  if (!inStock) {
    return "Épuisé";
  }
  const [left] = /\d+/.exec(availability) ?? [];
  return ["En stock", left].filter(Boolean).join(" : ");
}

function cartView(title: string, cart: CartState, locale: Locale, buttons: Button[]) {
  const words = texts[locale];
  return {
    title,
    items: cart.lines.map((line) => ({ title: `${line.quantity} × ${named(line)}`, price: line.total, image: line.image, buttons: [] })),
    note: words.total.replace("{total}", () => cart.total),
    buttons,
  };
}

/*
 * The tools that work in a shop for the visitor: show real products, fill
 * and change the basket, and lead to the payment page. A change happens at
 * once, since the visitor asked for it, and always comes with a way back.
 * Nothing here orders or pays. canTell says that the shop tells people when
 * a product is back.
 */
export function shopTools(cart: Cart, goodsOf: (productIDs: string[]) => Promise<Goods[]>, canTell = true): Record<string, SiteTool> {
  const settled = async (work: () => Promise<void>): Promise<Change> => {
    const before = await cart.read();
    await work();
    return { before, after: await cart.read() };
  };
  const undoOf = (before: CartState, locale: Locale): Button => ({ label: texts[locale].undo, tool: "restoreCart", args: { lines: before.lines.map(({ productID, choice, quantity }) => ({ productID, choice, quantity })) } });
  const steps = (state: CartState, locale: Locale): Button[] => [{ label: texts[locale].pay, tool: "openPage", args: { page: state.checkoutPage } }, { label: texts[locale].open, tool: "openPage", args: { page: state.cartPage } }];
  const changedView = (title: "added" | "changed") => (result: unknown, { locale }: { locale: Locale }) => {
    const { before, after } = kept.get(result as object) as Change;
    const touched = after.lines.filter((line) => before.lines.find((former) => former.lineID === line.lineID)?.quantity !== line.quantity);
    const buttons = [undoOf(before, locale)];
    if (after.lines.length > 0) {
      buttons.unshift(...steps(after, locale));
    }
    return cartView(texts[locale][title], { ...after, lines: touched }, locale, buttons);
  };
  const kept = new WeakMap<object, Change>();
  const told = (change: Change): object => {
    const result = { basket: forModel(change.after) };
    kept.set(result, change);
    return result;
  };
  const shownGoods = new WeakMap<object, Goods[]>();
  const tools: Record<string, SiteTool> = {
    showProducts: {
      run: async ({ productIDs }) => {
        const goods = await goodsOf((productIDs as string[]).slice(0, mostShown));
        if (goods.length === 0) {
          throw new Error("No such product. Take the productID from readStock.");
        }
        const result = { shown: goods.map(({ image: _image, ...entry }) => entry) };
        shownGoods.set(result, goods);
        return result;
      },
      view: (result, { args, locale }) => ({
        items: shownGoods.get(result as object)?.map((goods) => {
          const item = { title: goods.name, detail: [goods.fits?.split(". ")[0], stockOf(goods, locale)].filter(Boolean).join(" · "), price: goods.price, image: goods.image, buttons: buttonsOf(goods, locale, String(args.choice ?? ""), canTell) };
          if (goods.onSale) {
            return { ...item, formerPrice: goods.regularPrice };
          }
          return item;
        }),
        buttons: [],
      }),
    },
    readCart: {
      run: async () => forModel(await cart.read()),
      view: async (_result, { locale }) => {
        const state = await cart.read();
        if (state.lines.length === 0) {
          return { title: texts[locale].empty, items: [], buttons: [] };
        }
        return cartView(texts[locale].basket, state, locale, steps(state, locale));
      },
    },
    addToCart: {
      run: async ({ items }) => {
        const problems: string[] = [];
        const change = await settled(async () => {
          for (const { productID, quantity = 1, choice = "" } of items as Wanted[]) {
            try {
              await cart.add(productID, quantity, choice);
            } catch (error) {
              problems.push((error as Error).message);
            }
          }
        });
        if (problems.length === (items as Wanted[]).length) {
          throw new Error(problems.join(" "));
        }
        return Object.assign(told(change), { problems });
      },
      view: changedView("added"),
    },
    changeCart: {
      run: async ({ lines }) =>
        told(
          await settled(async () => {
            for (const { lineID, quantity } of lines as { lineID: string; quantity: number }[]) {
              await cart.set(lineID, quantity);
            }
          }),
        ),
      view: changedView("changed"),
    },
    restoreCart: {
      run: async ({ lines }) => {
        const wanted = lines as Required<Wanted>[];
        const isSame = (line: { productID: string; choice: string }) => (other: { productID: string; choice: string }) => other.productID === line.productID && other.choice === line.choice;
        const now = (await cart.read()).lines;
        for (const line of now) {
          const former = wanted.find(isSame(line));
          if (former?.quantity !== line.quantity) {
            await cart.set(line.lineID, former?.quantity ?? 0);
          }
        }
        for (const line of wanted.filter((entry) => !now.some(isSame(entry)))) {
          await cart.add(line.productID, line.quantity, line.choice);
        }
        return { basket: forModel(await cart.read()) };
      },
      view: (_result, { locale }) => ({ title: texts[locale].restored, items: [], buttons: [] }),
    },
  };
  const { coupon } = cart;
  if (coupon) {
    tools.applyCoupon = { run: async ({ code }) => told(await settled(() => coupon(String(code)))), view: changedView("changed") };
  }
  return tools;
}
