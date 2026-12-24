import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { themeStyles } from "@usewisp/embed-protocol/themes";
import { RichText } from "../../src/panel/richText.js";
import { escaped, list, photo } from "./site.js";
import type { DemoPage, DemoSite } from "./site.js";
import { rows } from "../../../connector/node/business.js";
import type { Collections } from "../../../connector/node/business.js";
import type { HelpArticle } from "../../../connector/demo/orbit.js";
import { orbitBusiness } from "../../../connector/demo/orbit.js";

const tracks = [
  ["Kick", "x...x...x...x..."],
  ["Snare", "....x.......x..x"],
  ["Hi-hat", "..x...x...x...xx"],
  ["Bass", "x..x..x...x..x.."],
] as const;

function steps([name, pattern]: (typeof tracks)[number], track: number): string {
  const pads = list([...pattern], (step, index) => `<button type="button" data-track="${track}" data-step="${index}" aria-pressed="${step === "x"}" aria-label="${name}, step ${index + 1}"></button>`);
  return `<div class="track"><span>${name}</span><div>${pads}</div></div>`;
}

const features = [
  ["Loops that answer each other", "Change one loop and the others follow: tempo, key, silence. You keep the idea, Orbit keeps time."],
  ["From studio to stage, no export", "The same project opens in stage mode. Clips turn into big buttons, and nothing can be deleted by mistake."],
  ["Your sounds stay with you", "Projects live on your disk. Sync is an option, not a condition."],
] as const;

const plans = [
  ["Free", "€0", "Eight tracks, every instrument, WAV export. No time limit."],
  ["Studio", "€9 a month", "Unlimited tracks, stage mode, sync on three computers. Or €89 a year."],
  ["Lifetime", "€249, once", "All of Studio, with every update of version 2 and version 3."],
] as const;

const published = (data: Collections) => rows<HelpArticle>(data, "articles").filter((article) => article.published);

/** The same rendering as in the back office, so what Nadia checks is what the public reads. */
function articlePage(article: HelpArticle): DemoPage {
  return { title: escaped(article.title), description: escaped(article.short), body: `<article class="article"><p><a href="/help">Help</a></p><h1>${escaped(article.title)}</h1>${renderToStaticMarkup(createElement(RichText, { text: article.body, site: "http://localhost:4514" }))}</article>` };
}

export const orbit: DemoSite = {
  key: "orbit",
  port: 4514,
  name: "orbit",
  about: "music software for Mac and Windows, version 2.0",
  mailbox: "help@orbit.example",
  fonts: ["space-grotesk", "dm-sans"],
  header: '<header class="top"><a class="logo" href="/">orbit®</a><nav aria-label="Main"><a href="/features">Features</a><a href="/pricing">Pricing</a><a href="/help">Help</a></nav><a class="get" href="/#machine">Try Orbit</a></header>',
  footer: '<footer class="bottom"><p class="logo">orbit®</p><p>macOS 13 and Windows 11, or later</p><p><a href="/help">Help</a> <a href="/pricing">Pricing</a> <a href="mailto:help@orbit.example">help@orbit.example</a></p></footer>',
  business: orbitBusiness,
  pages: (data) => ({
    "/": {
      title: "Find your sound",
      description: "Orbit 2.0: build loops, shape textures and go from the studio to the stage.",
      body: `<section class="hero">${photo("orbitHero", "Ribbon of violet light wound around itself")}<div><h1>Find your sound.</h1><p>Build loops, shape textures and take your tracks from the studio to the stage.</p><a class="button" href="#machine">Play right now</a></div></section>
<section class="machine" id="machine"><div class="machine-top"><h2>Nothing to install. Press play.</h2><div class="controls"><button type="button" class="button" data-play>Play</button><label>Tempo <output data-tempo>112</output><input type="range" min="70" max="160" value="112" data-speed></label></div></div><div class="grid">${list(tracks, steps)}</div><p>Switch the pads on and off while it plays. This is Orbit’s sequencer, in miniature.</p></section>
<section class="stage">${photo("orbitCrowd", "Crowd in front of an open-air stage at the end of the day")}<div>${list(features, ([title, text]) => `<h2>${title}</h2><p>${text}</p>`)}</div></section>
<section class="end"><h2>Eight free tracks, forever.</h2><p>Move to Studio when eight are not enough.</p><a class="button" href="/pricing">Compare the plans</a></section>`,
    },
    "/features": { title: "Features", description: "Linked loops, stage mode and local projects.", body: `<section class="head"><h1>Features</h1></section><section class="stage">${photo("orbitNight", "Crowd at night, blurred lights")}<div>${list(features, ([title, text]) => `<h2>${title}</h2><p>${text}</p>`)}<h2>Works with what you have</h2><p>VST3 and Audio Unit instruments, class-compliant USB MIDI keyboards, Core Audio and ASIO interfaces. AAX instruments are not supported.</p></div></section>` },
    "/pricing": { title: "Pricing", description: "Free, Studio or Lifetime.", body: `<section class="head"><h1>Pricing</h1><p>A purchase is refunded within 30 days, no questions asked.</p></section><ul class="plans">${list(plans, ([name, price, text]) => `<li><h2>${name}</h2><b>${price}</b><p>${text}</p></li>`)}</ul><section class="head"><h2>A school or a charity?</h2><p>Studio is half price. Write to help@orbit.example from your organisation’s address.</p></section>` },
    "/help": { title: "Help", description: "Find an answer about Orbit.", body: `<section class="head"><h1>Help</h1></section><form class="find" role="search"><input type="search" name="q" placeholder="Search the help" aria-label="Search the help"></form><ul class="articles">${list(published(data), (article) => `<li><a href="/help/${article.recordID}"><strong>${escaped(article.title)}</strong><span>${escaped(article.short)}</span></a></li>`)}</ul>` },
    ...Object.fromEntries(published(data).map((article) => [`/help/${article.recordID}`, articlePage(article)])),
  }),
  look: { theme: "midnight", ...themeStyles.midnight, displayName: "Nova", format: "search", placeholder: "Ask Nova", welcome: "Hello, I’m Nova, Orbit’s AI assistant. Sound, gear or licence: ask away.", translations: { fr: { placeholder: "Demander à Nova", welcome: "Bonjour, je suis Nova, l’assistante IA d’Orbit. Son, matériel ou licence : demandez.", starterQuestions: ["Pourquoi j’entends un retard ?", "Mon clavier MIDI marchera-t-il ?", "Quelle formule choisir ?"] } }, starterQuestions: ["Why do I hear latency?", "Will my MIDI keyboard work?", "Which plan should I choose?"], helpURL: "mailto:help@orbit.example" },
  rules: "Give the steps in order, with the exact names of the menus.",
  knowledge: {
    "plans.md": `# Plans and compatibility\n\n${list(plans, ([name, price, text]) => `## ${name}\n\n${price}. ${text}\n\n`)}## School discount\n\nStudio at half price for schools and charities.\n\n## Compatibility\n\nmacOS 13 and Windows 11 or later. VST3 and Audio Unit supported. AAX not supported. No version for Linux, iPad or Android.\n`,
  },
};
