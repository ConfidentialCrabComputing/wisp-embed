import { escaped, list } from "../demo/sites/site.js";
import { documents } from "./documents.js";
import type { Guide } from "./documents.js";
import { businesses, formats, shopCommand, startCommand, tools } from "./places.js";
import { read } from "./reader.js";
import { journeys } from "./scenarios.js";

const tabs = [
  { address: "/", name: "Ouvrir" },
  { address: "/tester", name: "Tester" },
  { address: "/lire", name: "Lire" },
];

const copy = (value: string, label: string) => `<button type="button" class="copy" data-copy="${escaped(value)}">${escaped(label)}</button>`;

export function layout(title: string, current: string, body: string): string {
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped(title)} · Guide Wisp</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/fonts.css">
<link rel="stylesheet" href="/guide.css">
<script type="module" src="/guide.js"></script>
</head>
<body>
<a class="skip" href="#contenu">Aller au contenu</a>
<header class="top">
<a class="home" href="/">Guide Wisp</a>
<nav aria-label="Rubriques">${list(tabs, (tab) => `<a href="${tab.address}"${["", ' aria-current="page"'][Number(tab.address === current)]}>${tab.name}</a>`)}</nav>
<div class="search" role="search">
<input type="search" aria-label="Chercher partout" placeholder="Chercher partout" autocomplete="off" aria-controls="resultats"><kbd>/</kbd>
<div id="resultats" hidden></div>
</div>
</header>
<main id="contenu">${body}</main>
</body>
</html>`;
}

function band(business: (typeof businesses)[number]): string {
  const { theme } = business;
  const style = `--ink:${theme.ink};--paper:${theme.paper};--accent:${theme.accent};--line:${theme.line};--title:${theme.titleFont};--text:${theme.font}`;
  const window = (address: string, name: string, shot: string) => `<a class="window" href="${address}" target="_blank" data-place="${address}"><img src="/shots/${shot}.jpg" alt="" width="1200" height="750"><span>${name}<i class="light" title="Vérification…"></i></span></a>`;
  return `<article class="band" style="${escaped(style)}">
<div class="words"><h2>${escaped(business.name)}</h2><p>${escaped(business.about)}</p><p class="small">${escaped(business.people)}. Format : ${escaped((formats.find((format) => format.key === business.format)?.name ?? "").toLowerCase())}.</p></div>
${window(business.site, "Le site", business.key)}
${window(business.office, "Le back-office", `${business.key}-office`)}
</article>`;
}

export function openPage(): string {
  return `<section class="intro"><h1>Tout ce qui tourne sur votre Mac</h1><p id="state" role="status">Vérification des adresses…</p></section>
<div class="down" id="down" hidden><p><strong>Quelque chose est éteint.</strong> Collez ces commandes dans un terminal, dans cet ordre.</p><p><code>${escaped(shopCommand)}</code>${copy(shopCommand, "Copier")}</p><p><code>${escaped(startCommand)}</code>${copy(startCommand, "Copier")}</p></div>
<section class="bands" aria-label="Les six entreprises">${list(businesses, band)}</section>
<section><h2>WordPress, Console et outils</h2><ul class="tools">${list(tools, (tool) => `<li><a href="${tool.address}" target="_blank" data-place="${tool.address}"><i class="light"></i>${escaped(tool.name)}</a><p>${escaped(tool.about)}</p>${toolCopies(tool.copies ?? [])}</li>`)}</ul></section>
<section><h2>Comparer les six formats</h2><p class="lead">Chaque case ouvre le site avec ce format, sans rien publier. Le format choisi pour chaque site est marqué.</p>
<div class="scroll" tabindex="0"><table class="formats"><thead><tr><th>Format</th>${list(businesses, (business) => `<th>${escaped(business.name)}</th>`)}</tr></thead><tbody>${list(formats, (format) => `<tr><th>${format.name}</th>${list(businesses, (business) => `<td><a href="${business.site}/#wisp-format=${format.key}" target="_blank"${["", ' class="chosen"'][Number(business.format === format.key)]}>${["Essayer", "Choisi"][Number(business.format === format.key)]}</a></td>`)}</tr>`)}</tbody></table></div></section>`;
}

function toolCopies(copies: { label: string; value: string }[]): string {
  if (copies.length === 0) {
    return "";
  }
  return `<p class="copies">${list(copies, (entry) => {
    if (entry.label === entry.value) {
      return `Identifiant et mot de passe : ${copy(entry.value, entry.label)}`;
    }
    return copy(entry.value, entry.label);
  })}</p>`;
}

export function testPage(): string {
  const total = journeys.reduce((count, journey) => count + journey.scenarios.length, 0);
  return `<section class="intro"><h1>${total} essais à faire</h1><p>Copiez la phrase, ouvrez la page, notez ce que vous voyez. Vos réponses restent dans ce navigateur.</p>
<div class="score"><p id="score" role="status">0 sur ${total}</p><button type="button" id="send">Copier mes retours</button><button type="button" class="quiet" id="clear">Tout remettre à zéro</button></div></section>
${list(
  journeys,
  (journey) => `<section class="journey"><h2>${escaped(journey.title)}</h2>${list(
    journey.scenarios,
    (scenario) => `<article class="scenario" id="${scenario.key}" data-title="${escaped(scenario.title)}">
<header><h3>${escaped(scenario.title)}</h3><p>${list(scenario.open, (place) => `<a href="${place.address}" target="_blank">${escaped(place.label)}</a>`)}</p></header>
${say(scenario.say)}
<ol>${list(scenario.steps, (step) => `<li>${escaped(step)}</li>`)}</ol>
<p class="expect"><b>Vous devez voir</b> ${escaped(scenario.expect)}</p>
<div class="verdict" role="group" aria-label="Votre avis"><button type="button" data-verdict="ok" aria-pressed="false">Ça marche</button><button type="button" data-verdict="problem" aria-pressed="false">Problème</button></div>
<textarea aria-label="Ce qui ne va pas" placeholder="Qu’est-ce qui ne va pas ?" rows="2" hidden></textarea>
</article>`,
  )}</section>`,
)}`;
}

function say(text: string | undefined): string {
  if (!text) {
    return "";
  }
  return `<p class="say"><q>${escaped(text)}</q>${copy(text, "Copier")}</p>`;
}

function shelves(current?: Guide): string {
  const groups = [...new Set(documents.map((guide) => guide.group))];
  return list(groups, (group) => `<h2>${escaped(group)}</h2><ul>${list(documents.filter((guide) => guide.group === group), (guide) => `<li><a href="/lire/${guide.documentID}"${["", ' aria-current="page"'][Number(guide === current)]}>${escaped(guide.title)}</a>${about(guide, current)}</li>`)}</ul>`);
}

function about(guide: Guide, current: Guide | undefined): string {
  if (current || guide.about === "") {
    return "";
  }
  return `<p>${escaped(guide.about)}</p>`;
}

export function shelfPage(): string {
  return `<section class="intro"><h1>Les documents</h1><p>Pour savoir où on en est, commencez par le <a href="/lire/bilan">bilan UX</a>.</p></section><div class="shelves">${shelves()}</div>`;
}

export function documentPage(guide: Guide): string {
  const { html, headings } = read(guide);
  const parts = headings.filter((heading) => heading.depth === 2);
  let outline = "";
  if (parts.length > 1) {
    outline = `<nav class="outline" aria-label="Dans cette page"><h2>Dans cette page</h2><ul>${list(parts, (part) => `<li><a href="#${part.anchor}">${escaped(part.text)}</a></li>`)}</ul></nav>`;
  }
  return `<div class="reader"><nav class="shelves" aria-label="Documents">${shelves(guide)}</nav><article class="text">${html}</article>${outline}</div><dialog id="capture"><img alt="Capture d’écran du testeur"><button type="button">Fermer</button></dialog>`;
}
