import { fileURLToPath } from "node:url";
import { sites } from "../demo/sites/sites.js";

export interface Tool {
  key: string;
  name: string;
  address: string;
  about: string;
  copies?: { label: string; value: string }[];
}

const abouts: Record<string, string> = {
  f8: "Boutique photo. Partage son stock et ses commandes avec WordPress.",
  bob: "Salon de coiffure. Rendez-vous, agenda, fournitures.",
  noces: "Site de mariage. Réponses des invités, régimes, traiteur.",
  orbit: "Logiciel de musique. Aide, support, licences.",
  vet: "Clinique vétérinaire. Urgences, pharmacie, rappels de vaccins.",
  law: "Cabinet d’avocats. Délais, conflits d’intérêts, pièces à demander, factures.",
};

const people: Record<string, string> = {
  f8: "Maud gère la boutique",
  bob: "Bob tient le salon",
  noces: "Margaux organise",
  orbit: "Nadia répond au support",
  vet: "Dr Lemoine a tous les droits, Hugo est à l’accueil",
  law: "Élodie et Tunde sont avocats, Jonas est assistant juridique",
};

export const formats = [
  { key: "bubble", name: "Bulle" },
  { key: "teaser", name: "Bulle avec message" },
  { key: "bar", name: "Barre en bas" },
  { key: "side", name: "Panneau de côté" },
  { key: "block", name: "Bloc dans la page" },
  { key: "search", name: "Recherche" },
];

export const businesses = sites.map((site) => ({
  key: site.key,
  name: site.name,
  site: `http://localhost:${site.port}`,
  office: `http://localhost:${site.port}/office`,
  about: abouts[site.key] ?? site.about,
  people: people[site.key] ?? "",
  format: site.look.format,
  theme: site.business.theme,
  fonts: site.fonts,
}));

export const newShop = "http://localhost:8490";

export const keyFile = fileURLToPath(new URL("../.local/real-enrollment-key.pem", import.meta.url));

export const tools: Tool[] = [
  { key: "admin", name: "WordPress, côté gérant", address: "http://localhost:8480/wp-admin/admin.php?page=wisp-embed", about: "Le menu Wisp de la boutique WooCommerce. C’est là qu’un client se relie.", copies: [{ label: "owner", value: "owner" }] },
  { key: "shop", name: "WordPress, côté visiteur", address: "http://localhost:8480", about: "La même boutique que F/8 Supply, vue par un acheteur." },
  { key: "newShop", name: "Boutique neuve", address: `${newShop}/wp-admin/admin.php?page=wisp-embed`, about: "Une boutique WooCommerce jamais reliée, pour vivre la première installation. Se connecter avec owner / owner.", copies: [{ label: "owner", value: "owner" }] },
  { key: "practice", name: "WordPress sans boutique", address: "http://localhost:8470/wp-admin/admin.php?page=wisp-embed", about: "Un cabinet de kiné, avec une extension de rendez-vous que nous n’avons pas écrite. Démarrer avec pnpm local up --practice. Se connecter avec owner / owner.", copies: [{ label: "owner", value: "owner" }] },
  { key: "prestashop", name: "PrestaShop", address: "http://localhost:8460/admin-local/", about: "Une boutique PrestaShop, avec le module Wisp. Démarrer avec pnpm local up --prestashop. Le menu Wisp est sous Improve.", copies: [{ label: "E-mail", value: "owner@shop.example" }, { label: "Mot de passe", value: "owner-local-1" }] },
  { key: "console", name: "Console Wisp", address: "http://localhost:5190/install", about: "Là où l’on règle les assistants. Demande votre compte Wisp.", copies: [{ label: "Chemin du fichier de clé", value: keyFile }] },
  { key: "mailbox", name: "Boîte aux lettres", address: "http://localhost:8025", about: "Tous les e-mails des six entreprises et de WordPress arrivent ici, et nulle part ailleurs." },
  { key: "focale", name: "Atelier Focale", address: "http://localhost:4501/produits/boitier-orion-m2", about: "Boutique d’essai simple, en français." },
  { key: "nordvik", name: "Nordvik Cycles", address: "http://localhost:4502/bikes/harbour-7", about: "Boutique d’essai simple, en anglais." },
  { key: "difficult", name: "Page difficile", address: "http://localhost:4501/difficile", about: "Styles agressifs, bandeau de cookies, contenu remplacé. Pour voir si le widget tient." },
];

const root = fileURLToPath(new URL("../../..", import.meta.url));
const environment = fileURLToPath(new URL("../../../../wisp-embed/.env", import.meta.url));

export const startCommand = `cd ${root} && pnpm --filter @wisp-embed/widget local --env-file ${environment}`;
export const shopCommand = `${root}packages/connector/wordpress/setup.sh`;
