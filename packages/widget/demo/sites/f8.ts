import { themeStyles } from "@usewisp/embed-protocol/themes";
import { escaped, list, photo } from "./site.js";
import type { DemoPage, DemoSite } from "./site.js";
import { f8Products } from "../../../connector/demo/f8Products.js";
import { deliveryPrice, f8Business, freeDeliveryFrom, isPublic, mountsOf } from "../../../connector/demo/f8.js";
import { euros, onSale, priceOf } from "../../../connector/demo/f8Prices.js";
import type { ShopProduct } from "../../../connector/demo/f8.js";
import { rows, spokenDate } from "../../../connector/node/business.js";
import type { Collections } from "../../../connector/node/business.js";

const onSite = (data: Collections) => rows<ShopProduct>(data, "products").filter(isPublic);

const shelves = { lenses: "Lenses", cameras: "Cameras", accessories: "Accessories" };

function crossedOut(product: ShopProduct): string {
  if (!onSale(product)) {
    return "";
  }
  return ` <s>${euros(product.regular)}</s>`;
}

function mainPhoto(product: ShopProduct): string {
  if (product.picture === "") {
    return '<span class="no-photo">No photo yet</span>';
  }
  return photo(product.picture, product.pictureTexts[0] || product.name);
}

function fitLine(product: ShopProduct): string {
  const mounts = mountsOf(product);
  if (mounts.length === 0) {
    return "";
  }
  return `<span class="fits">For ${mounts.join(", ")}</span>`;
}

function shortStock(product: ShopProduct): string {
  if (product.stock > 0) {
    return "In stock";
  }
  if (product.arrival) {
    return `Back around ${spokenDate(product.arrival, { day: "numeric", month: "long" })}`;
  }
  return "Out of stock";
}

function choiceOf(product: ShopProduct): string {
  const mounts = mountsOf(product);
  if (mounts.length < 2) {
    return `<input type="hidden" name="mount" value="${mounts[0] ?? ""}">`;
  }
  return `<fieldset class="mounts"><legend>Your camera’s mount</legend>${list(mounts, (mount) => `<label><input type="radio" name="mount" value="${mount}" required><span>${mount}</span></label>`)}</fieldset>`;
}

/** Buying, or being told when the product is back: neither needs the Assistant. */
function buyForm(product: ShopProduct): string {
  if (product.stock > 0) {
    return `<form class="cart" data-buy="${product.recordID}">${choiceOf(product)}<button>Add to basket</button><p role="status" data-said></p></form>`;
  }
  return `<form class="cart" data-restock="${product.recordID}">${choiceOf(product)}<label>Your e-mail or phone number<input name="contact" autocomplete="email" required maxlength="200"></label><button>Tell me when it is back</button><p role="status" data-said></p></form>`;
}

function card(product: ShopProduct): string {
  return `<li><a class="card" href="/product/${product.recordID}">${mainPhoto(product)}<span class="card-text"><strong>${escaped(product.name)}</strong><span>${escaped(product.short)}</span>${fitLine(product)}<b>${euros(priceOf(product))}${crossedOut(product)}</b><i data-out="${product.stock === 0}">${shortStock(product)}</i></span></a></li>`;
}

function shelfPage(data: Collections, shelf: keyof typeof shelves, intro: string): DemoPage {
  const items = onSite(data).filter((product) => product.shelf === shelf);
  return { title: shelves[shelf], description: intro, body: `<section class="shelf"><h1>${shelves[shelf]}</h1><p>${intro}</p><ul class="cards">${list(items, card)}</ul></section>` };
}

function stockLine(product: ShopProduct): string {
  if (product.stock > 0 && !product.counted) {
    return "In stock, ships tomorrow";
  }
  if (product.stock > 0) {
    return `${product.stock} in stock, ships tomorrow`;
  }
  if (product.arrival) {
    return `Out of stock, back around ${spokenDate(product.arrival, { day: "numeric", month: "long" })}`;
  }
  return "Out of stock, no date yet";
}

function productPage(product: ShopProduct): DemoPage {
  let availability = "https://schema.org/OutOfStock";
  if (product.stock > 0) {
    availability = "https://schema.org/InStock";
  }
  let fits = "";
  if (product.fits) {
    fits = `<h2>Compatibility</h2><p>${product.fits}</p>`;
  }
  let gallery = "";
  if (product.gallery.length > 0) {
    gallery = `<div class="gallery">${list(product.gallery, (picture, index) => photo(picture, product.pictureTexts[index + 1] || product.name))}</div>`;
  }
  let saleEnds = "";
  if (onSale(product) && product.ends) {
    saleEnds = `<p>Sale until ${spokenDate(product.ends)}.</p>`;
  }
  return {
    title: escaped(product.name),
    description: `${escaped(product.short)}. ${euros(priceOf(product))}, ${product.condition.toLowerCase()}.`,
    data: { "@context": "https://schema.org", "@type": "Product", name: product.name, description: product.short, offers: { "@type": "Offer", price: priceOf(product), priceCurrency: "EUR", availability } },
    body: `<article class="product">${mainPhoto(product)}<div class="product-text"><p class="trail"><a href="/${product.shelf}">${shelves[product.shelf as keyof typeof shelves]}</a></p><h1>${escaped(product.name)}</h1><p class="lead">${escaped(product.short)}</p><p class="price">${euros(priceOf(product))}${crossedOut(product)}</p>${saleEnds}<p class="stock">${product.condition}. ${stockLine(product)}.</p>${buyForm(product)}<div data-wisp-block></div>${list(product.description.split("\n\n"), (text) => `<p>${escaped(text)}</p>`)}${gallery}${fits}<h2>Specifications</h2><table>${list(product.specs.map((spec) => spec.split(": ")), ([name, value]) => `<tr><th>${escaped(name ?? "")}</th><td>${escaped(value ?? "")}</td></tr>`)}</table></div></article>`,
  };
}

const lengths: [number, string, string][] = [
  [28, "The whole street. You are in it, two steps away.", "/product/halden-28-f2"],
  [35, "What the eye really looks at.", "/product/halden-35-f14"],
  [50, "One person, one gesture, a little background.", "/product/norr-50-f12"],
];

function finder(data: Collections): string {
  const shown = lengths.filter(([, , link]) => onSite(data).some((product) => link === `/product/${product.recordID}`));
  const first = shown.find(([length]) => length === 35) ?? shown[0];
  if (!first) {
    return "";
  }
  return `<section class="finder"><div class="finder-text"><h2>What each focal length sees</h2><p>Same photographer, same street corner. Only the lens changes.</p><div class="lengths" role="group" aria-label="Focal length">${list(shown, ([length, text, link]) => `<button type="button" data-length="${length}" data-text="${text}" data-link="${link}" aria-pressed="${length === first[0]}">${length} mm</button>`)}</div><p class="finder-note"><span data-note>${first[1]}</span> <a data-link-out href="${first[2]}">See the lens</a></p></div><div class="view" data-view="${first[0]}">${photo("f8Neon", "Shopping street at night, covered in neon signs")}<i></i></div></section>`;
}

const home = (data: Collections): DemoPage => ({
  title: "Prime lenses and light cameras",
  description: "Prime lenses, compact cameras and used gear serviced in our Nantes workshop.",
  body: `<section class="hero">${photo("f8Hero", "Close-up of a prime lens")}<div><h1>Prime lenses.</h1><p>Fast glass, less weight. Find a fixed focal length for your next day on the street.</p><a class="button" href="/lenses">Shop lenses</a></div></section>
${finder(data)}
<section class="shelf"><h2>In the shop this week</h2><ul class="cards">${list(onSite(data).filter((product) => ["halden-35-f14", "takumi-50-f18-serviced", "pilote-r2", "pilote-r2-occasion"].includes(product.recordID)), card)}</ul></section>
<section class="split">${photo("f8Ring", "Focus ring of an old lens")}<div><h2>Used gear goes on the bench first</h2><p>Maud or Idriss takes each piece apart, cleans it and tests it. We note the flaws, write them on the page, and guarantee the whole thing for a year.</p><p>Selling something? Send three photos to tradein@f8supply.example. You get an offer within 48 hours.</p><a href="/services">Delivery, returns and trade-in</a></div></section>`,
});

const services: DemoPage = {
  title: "Delivery, returns and trade-in",
  description: "Delivery times and costs, 30-day returns, guarantees and gear trade-in.",
  body: `<article class="text"><h1>Delivery, returns and trade-in</h1><h2>Delivery</h2><p>An order placed before 15:00 leaves the same day. It costs €6.90 in France, and nothing from €150. To Belgium, Switzerland and Luxembourg it costs €14.</p><h2>Returns</h2><p>You have 30 days for new gear and 14 days for used gear. The return is free if the item has a fault. Otherwise the label costs €6.90.</p><h2>Guarantee</h2><p>New gear is guaranteed for two years, serviced used gear for one. The guarantee covers parts and labour, not drops or water.</p><h2>Trade-in</h2><p>We take lenses and cameras in working order. The offer is valid for ten days. We pay by transfer within three days, or in store credit with 10% on top.</p><h2>The workshop</h2><p>14 quai de la Fosse, 44000 Nantes. Tuesday to Saturday, 10:00 to 18:30. A sensor cleaning costs €55 and takes 24 hours.</p></article>`,
};

function basket(data: Collections): DemoPage {
  const goods = Object.fromEntries(onSite(data).map((product) => [product.recordID, { name: product.name, mounts: mountsOf(product), price: priceOf(product), stock: product.stock, counted: product.counted }]));
  const facts = JSON.stringify({ goods, freeDeliveryFrom, deliveryPrice }).replaceAll("<", "\\u003c");
  return {
    title: "Basket",
    description: "Your basket.",
    body: `<section class="text basket-page"><h1>Basket</h1><div data-cart><p>Your basket is empty.</p></div><form data-order hidden><h2>Delivery in France</h2><label>Name<input name="name" autocomplete="name" required maxlength="120"></label><label>E-mail<input name="email" type="email" autocomplete="email" required maxlength="200"></label><label>Address<input name="address" autocomplete="street-address" required maxlength="300"></label><p class="problem" role="alert" hidden></p><button>Place the order</button><p>Example shop: nothing is charged.</p></form><script type="application/json" data-goods>${facts}</script></section>`,
  };
}

export const f8: DemoSite = {
  key: "f8",
  port: 4511,
  name: "F/8 Supply",
  about: "online shop for prime lenses and serviced used photo gear, in Nantes, France",
  mailbox: "hello@f8supply.example",
  fonts: ["space-grotesk", "ibm-plex-sans"],
  header: '<header class="top"><a class="logo" href="/">F/8 SUPPLY</a><nav aria-label="Main"><a href="/cameras">Cameras</a><a href="/lenses">Lenses</a><a href="/accessories">Accessories</a></nav><a class="basket" href="/basket">Basket <span data-count></span></a></header>',
  footer: '<footer class="bottom"><p><strong>F/8 Supply</strong><br>14 quai de la Fosse, Nantes<br>Tuesday to Saturday, 10:00 – 18:30</p><p><a href="/services">Delivery, returns and trade-in</a><br><a href="mailto:hello@f8supply.example">hello@f8supply.example</a></p></footer>',
  business: f8Business,
  pages: (data) => ({
    "/": home(data),
    "/lenses": shelfPage(data, "lenses", "Fixed focal lengths, new or serviced. No zooms."),
    "/cameras": shelfPage(data, "cameras", "Cameras you keep on you all day."),
    "/accessories": shelfPage(data, "accessories", "Few things, chosen to last."),
    "/services": services,
    "/basket": basket(data),
    ...Object.fromEntries(onSite(data).map((product) => [`/product/${product.recordID}`, productPage(product)])),
  }),
  look: { theme: "carbon", ...themeStyles.carbon, displayName: "Kit", format: "block", blockTitle: "Will it fit your camera?", placeholder: "Your camera, what you shoot…", welcome: "Hello, I’m Kit, the AI assistant of F/8 Supply. Tell me what you photograph.", starterQuestions: ["Which lens fits my camera?", "How long does delivery take?"], translations: { fr: { blockTitle: "Ira-t-il sur votre appareil ?", placeholder: "Votre appareil, ce que vous photographiez…", welcome: "Bonjour, je suis Kit, l’assistant IA de F/8 Supply. Dites-moi ce que vous photographiez.", starterQuestions: ["Quel objectif va sur mon appareil ?", "Quels sont les délais de livraison ?"] } }, helpURL: "mailto:hello@f8supply.example" },
  questions: (path, data) => {
    const product = onSite(data).find((entry) => path === `/product/${entry.recordID}`);
    if (path === "/basket") {
      return { en: ["How long does delivery take?", "Can I return it?"], fr: ["Quels sont les délais de livraison ?", "Puis-je le retourner ?"] };
    }
    if (!product) {
      return undefined;
    }
    if (product.stock === 0) {
      return { en: ["Will it fit my camera?", "When will it be back?", "What else would suit me?"], fr: ["Ira-t-il sur mon appareil ?", "Quand revient-il ?", "Qu’est-ce qui m’irait aussi ?"] };
    }
    return { en: ["Will it fit my camera?", "What is it good for?", "Can I return it?"], fr: ["Ira-t-il sur mon appareil ?", "Pour quoi est-il fait ?", "Puis-je le retourner ?"] };
  },
  rules: `First ask yourself whether the visitor's camera takes other lenses at all. These have a lens that does not come off, so none of our lenses fits them: Leica Q, Q2 and Q3, Fujifilm X100 models, Ricoh GR models, Sony RX1 and RX100. A visitor who says "Q3" most likely means the Leica Q3.
- Then the mount. Sony Alpha mirrorless (A1, A7, A9, A6000 series) and FX: Sony E. Older Sony Alpha reflex cameras (A58, A77, A99): Sony A, for which we have nothing. Nikon Z models: Nikon Z. Nikon D models: Nikon F. Fujifilm X-T, X-H, X-S, X-E and X-Pro: Fujifilm X. Leica SL, Panasonic Lumix S and Sigma fp: L. Canon EOS R: Canon RF. Panasonic Lumix G and GH, OM System and Olympus: Micro Four Thirds.
- Our lenses exist in Sony E, Nikon Z, Fujifilm X and L, not all in each. M42 lenses need a ring, and we sell the one for Sony E only. We have nothing for Nikon F, Canon RF or Micro Four Thirds.`,
  knowledge: {
    "products.md": `# F/8 Supply products\n\nThe stock and the prices change: read them with readStock.\n\n${list(f8Products, (product) => `## ${product.name}\n\n${product.short}. ${product.state}.\n\n${product.fits}\n\n${list(product.specs, ([name, value]) => `- ${name}: ${value}\n`)}\n`)}`,
    "services.md": "# F/8 Supply services\n\n## Delivery\n\nOrders placed before 15:00 leave the same day. €6.90 in France, free from €150. Belgium, Switzerland and Luxembourg: €14.\n\n## Returns\n\nTime to return: 30 days for new gear, 14 days for used gear. Free return for a fault, otherwise €6.90.\n\n## Guarantee\n\nNew: two years. Serviced used gear: one year. Drops and water damage excluded.\n\n## Trade-in\n\nOffer within 48 hours, valid for ten days. Store credit with 10% on top.\n\n## Workshop\n\n14 quai de la Fosse, Nantes. Tuesday to Saturday, 10:00 to 18:30. Sensor cleaning: €55, 24 hours.\n",
  },
};
