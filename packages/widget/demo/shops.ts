import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";

interface Product {
  path: string;
  name: string;
  price: string;
  amount: string;
  currency: string;
  stock: string;
  available: boolean;
  summary: string;
  facts: [string, string][];
  text: string[];
}

export interface Shop {
  key: "focale" | "nordvik";
  port: number;
  language: "fr" | "en";
  name: string;
  tagline: string;
  ask: string;
  details: string;
  products: Product[];
}

export const shops: Shop[] = [
  {
    key: "focale",
    port: 4501,
    language: "fr",
    name: "Atelier Focale",
    tagline: "Boîtiers et objectifs, révisés à Nantes",
    ask: "Poser une question sur ce produit",
    details: "Caractéristiques",
    products: [
      {
        path: "/produits/boitier-orion-m2",
        name: "Boîtier Orion M2",
        price: "1 890 €",
        amount: "1890.00",
        currency: "EUR",
        stock: "3 en stock, expédition sous 24 h",
        available: true,
        summary: "Boîtier hybride plein format de 33 mégapixels, monture Orion L.",
        facts: [["Capteur", "Plein format, 33 Mpx"], ["Monture", "Orion L"], ["Vidéo", "4K à 60 images par seconde, avec recadrage 1,5x"], ["Stabilisation", "5 axes, 6 vitesses"], ["Poids", "598 g avec batterie"], ["Cartes", "1 CFexpress type B et 1 SD UHS-II"]],
        text: ["L’Orion M2 filme en 4K jusqu’à 60 images par seconde. Au-delà de 30 images par seconde, l’image est recadrée de 1,5x.", "La batterie LX-90 tient environ 520 photos. Elle est aussi compatible avec l’Orion M1.", "Le boîtier est livré nu, avec une batterie, un chargeur USB-C et une courroie. Aucun objectif n’est inclus."],
      },
      {
        path: "/produits/objectif-lumen-35",
        name: "Objectif Lumen 35 mm f/1.8",
        price: "549 €",
        amount: "549.00",
        currency: "EUR",
        stock: "Épuisé, retour prévu le 18 janvier",
        available: false,
        summary: "Focale fixe lumineuse et compacte pour le reportage, monture Orion L.",
        facts: [["Monture", "Orion L"], ["Ouverture", "f/1.8 à f/16"], ["Mise au point minimale", "24 cm"], ["Filtre", "52 mm"], ["Poids", "285 g"]],
        text: ["Le Lumen 35 mm couvre le plein format. Sur un boîtier APS-C à monture Orion L, il cadre comme un 52 mm.", "Il n’est pas stabilisé et compte sur la stabilisation du boîtier.", "La construction résiste aux projections, mais l’objectif n’est pas étanche."],
      },
    ],
  },
  {
    key: "nordvik",
    port: 4502,
    language: "en",
    name: "Nordvik Cycles",
    tagline: "City and touring bikes, built to order",
    ask: "Ask about this bike",
    details: "Specifications",
    products: [
      {
        path: "/bikes/harbour-7",
        name: "Harbour 7 city bike",
        price: "€1,240",
        amount: "1240.00",
        currency: "EUR",
        stock: "Built to order, ready in 9 working days",
        available: true,
        summary: "A quiet seven-speed city bike with a belt drive and full lights.",
        facts: [["Frame", "Steel, sizes S, M and L"], ["Gears", "7-speed hub"], ["Drive", "Carbon belt"], ["Tyres", "700 x 38c"], ["Rear rack", "Holds up to 25 kg"], ["Weight", "14.2 kg in size M"]],
        text: ["Size S fits riders from 155 to 168 cm, M from 168 to 180 cm and L from 180 to 194 cm.", "The rear rack takes a child seat with a standard frame clamp, up to 22 kg including the seat.", "The belt needs no oil. Replace it after about 20,000 km."],
      },
    ],
  },
];

const css = readFileSync(new URL("shop.css", import.meta.url), "utf8");
const script = readFileSync(new URL("shop.js", import.meta.url), "utf8");

function structured(product: Product): string {
  let availability = "https://schema.org/OutOfStock";
  if (product.available) {
    availability = "https://schema.org/InStock";
  }
  return JSON.stringify({ "@context": "https://schema.org", "@type": "Product", name: product.name, description: product.summary, offers: { "@type": "Offer", price: product.amount, priceCurrency: product.currency, availability } });
}

function page(shop: Shop, title: string, description: string, body: string, head: string, snippet: string): string {
  return `<!doctype html>
<html lang="${shop.language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} – ${shop.name}</title>
<meta name="description" content="${description}">
<link rel="stylesheet" href="/shop.css">
${head}
</head>
<body class="${shop.key}">
<header><a href="/">${shop.name}</a><span>${shop.tagline}</span></header>
<main>${body}</main>
<script defer src="/shop.js"></script>
${snippet}
</body>
</html>`;
}

function home(shop: Shop): string {
  const cards = shop.products.map((product) => `<li><a href="${product.path}"><strong>${product.name}</strong><span>${product.summary}</span><em>${product.price}</em></a></li>`).join("");
  return `<h1>${shop.tagline}</h1><ul class="cards">${cards}</ul>`;
}

function productPage(shop: Shop, product: Product): string {
  const facts = product.facts.map(([name, value]) => `<tr><th>${name}</th><td>${value}</td></tr>`).join("");
  return `<article data-product="${product.name}"><h1>${product.name}</h1><p class="lead">${product.summary}</p><p class="price">${product.price}</p><p>${product.stock}</p><p><button type="button" data-ask="${product.name}">${shop.ask}</button></p><h2>${shop.details}</h2><table>${facts}</table>${product.text.map((text) => `<p>${text}</p>`).join("")}<div id="inline-assistant"></div></article>`;
}

function difficultPage(shop: Shop): string {
  return `<h1>Page difficile</h1><p>Styles agressifs, bandeau en bas, contenu remplacé sans rechargement.</p>
<p><button type="button" data-wisp-open>Ouvrir l’assistant</button> <button type="button" data-next>Changer de contenu</button> <button type="button" data-empty>Retirer le contenu principal</button></p>
<p><label>Un champ du site <input type="text" name="field"></label></p>${home(shop)}`;
}

/*
 * Serves one example shop on localhost under a strict CSP. A product address
 * ending in /inline shows the assistant inside the page instead, and
 * /difficile is a page that fights any added element.
 */
export function startShop(shop: Shop, panelBase: string, snippet: (inline: boolean) => string): Promise<Server> {
  const policy = `default-src 'none'; script-src 'self' ${panelBase}; style-src 'self'; frame-src http://localhost:*; base-uri 'none'; form-action 'self'`;
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const send = (type: string, body: string, status = 200) => {
      response.writeHead(status, { "content-type": `${type}; charset=utf-8`, "content-security-policy": policy, "cache-control": "no-store" });
      response.end(body);
    };
    if (path === "/shop.css") {
      send("text/css", css);
      return;
    }
    if (path === "/shop.js") {
      send("text/javascript", script);
      return;
    }
    const inline = path.endsWith("/inline");
    const product = shop.products.find((entry) => entry.path === path.replace(/\/inline$/, ""));
    if (product) {
      send("text/html", page(shop, product.name, product.summary, productPage(shop, product), `<script type="application/ld+json">${structured(product)}</script>`, snippet(inline)));
      return;
    }
    if (path === "/difficile") {
      const body = page(shop, "Page difficile", "Une page difficile", difficultPage(shop), "", snippet(false));
      send("text/html", body.replace(`class="${shop.key}"`, 'class="difficult"').replace("</main>", '</main><div class="cookies">Ce site utilise des cookies. <button type="button" data-accept>Accepter</button></div>'));
      return;
    }
    if (path === "/") {
      send("text/html", page(shop, shop.name, shop.tagline, home(shop), "", snippet(false)));
      return;
    }
    send("text/plain", "Not found", 404);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(shop.port, "localhost", () => resolve(server));
  });
}
