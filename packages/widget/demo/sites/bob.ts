import { themeStyles } from "@usewisp/embed-protocol/themes";
import { list, photo } from "./site.js";
import type { DemoSite } from "./site.js";
import { bobBusiness, bobCalendar, bobServices } from "../../../connector/demo/bob.js";

interface Service {
  name: string;
  price: string;
  minutes: string;
  weeks: number;
  note: string;
}

const groups: { title: string; services: Service[] }[] = [
  {
    title: "Cut",
    services: [
      { name: "The bob", price: "€68", minutes: "50 min", weeks: 9, note: "Wash, cut, blow-dry. From chin to jaw." },
      { name: "The short cut", price: "€58", minutes: "40 min", weeks: 5, note: "Pixie, crop, clean nape. We tidy the nape for free within three weeks." },
      { name: "Long layers", price: "€74", minutes: "1 h", weeks: 14, note: "For lengths below the shoulder. We keep the volume and take out the weight." },
      { name: "Just the fringe", price: "€18", minutes: "15 min", weeks: 4, note: "No appointment needed, Tuesday to Thursday." },
    ],
  },
  {
    title: "Colour",
    services: [
      { name: "The gloss", price: "€45", minutes: "30 min", weeks: 6, note: "Shine and a hint of tone. Ammonia free, it fades without a visible root." },
      { name: "Plant colour", price: "€85", minutes: "2 h", weeks: 8, note: "Plants and hot water. It covers up to 50% grey." },
      { name: "Balayage", price: "from €140", minutes: "2 h 30", weeks: 18, note: "Painted by hand. Gloss and blow-dry included." },
    ],
  },
];

function row(service: Service): string {
  return `<li><h3>${service.name}</h3><p>${service.note}</p><p class="cost"><b>${service.price}</b> ${service.minutes}</p><p class="hold"><meter min="0" max="18" value="${service.weeks}"></meter><span>holds ${service.weeks} weeks</span></p></li>`;
}

const priceList = list(groups, (group) => `<section class="menu"><h2>${group.title}</h2><ul>${list(group.services, row)}</ul></section>`);

const team = [
  ["Bob Marchetti", "Opened the salon in 2016. Short cuts and bobs, Tuesday to Saturday."],
  ["Inès Kaddour", "Plant colour and balayage. Away on Wednesdays."],
  ["Jun Morel", "Curls and coils, cut dry. Thursday to Saturday."],
] as const;

export const bob: DemoSite = {
  key: "bob",
  port: 4512,
  name: "bob studio",
  about: "hair salon in Le Marais, Paris",
  mailbox: "hello@bobstudio.example",
  fonts: ["dm-sans", "manrope"],
  header: '<header class="top"><a class="logo" href="/">bob studio</a><nav aria-label="Main"><a href="/services">Services</a><a href="/stylists">Stylists</a><a href="/visit">Visit us</a></nav><a class="book" href="/book">Book a cut</a></header>',
  footer: '<footer class="bottom"><p class="sign">bob studio</p><p>31 rue de Saintonge, Paris 3<sup>e</sup><br>Tuesday – Saturday, 10:00 – 19:30<br>Thursday until 21:00</p><p><a href="tel:+33199002714">+33 1 99 00 27 14</a><br><a href="mailto:hello@bobstudio.example">hello@bobstudio.example</a></p></footer>',
  business: bobBusiness,
  pages: () => ({
    "/": {
      title: "Good hair days",
      description: "Short cuts, soft layers and colour that grows out beautifully. Hair salon in Le Marais, Paris.",
      body: `<section class="hero">${photo("bobHero", "Profile of a woman with brown hair cut in a bob with a fringe")}<div><h1>Good hair days.</h1><p>Short cuts, soft layers and colour that grows out beautifully. Find us in Le Marais.</p><a class="button" href="/book">Book a cut</a></div></section>
<section class="promise"><h2>Judge a good cut two months later.</h2><p>So for every service we show how long it holds before the next visit. It is the most useful number on the menu, and nobody gives it.</p></section>
${priceList}
<section class="looks"><figure>${photo("bobShort", "Short blond cut, clean nape")}<figcaption>The short cut, cool blond</figcaption></figure><figure>${photo("bobBraid", "Braid on light brown hair")}<figcaption>Balayage, seventeen weeks later</figcaption></figure><figure>${photo("bobSwing", "Long hair in motion")}<figcaption>Long layers</figcaption></figure></section>
<section class="visit"><h2>First visit?</h2><p>Come with clean, dry hair, styled the way you wear it. We talk for ten minutes before any water is involved.</p><a class="button" href="/book">Book a cut</a></section>`,
    },
    "/services": { title: "Services and prices", description: "Every price, every duration, and how long each cut or colour holds.", body: `<section class="intro"><h1>The menu</h1><p>Wash and blow-dry are always included. Under 26: 20% off, Tuesday to Thursday.</p></section>${priceList}<section class="intro small"><h2>Before a colour</h2><p>A skin test is required 48 hours before any first colour. It is free and takes five minutes. Without a test, we swap the colour for a cut.</p></section>` },
    "/stylists": { title: "Stylists", description: "Bob, Inès and Jun.", body: `<section class="intro"><h1>Three pairs of hands</h1></section><section class="team">${photo("bobHands", "Hands in long hair")}<dl>${list(team, ([name, text]) => `<div><dt>${name}</dt><dd>${text}</dd></div>`)}</dl></section>` },
    "/visit": { title: "Visit us", description: "Address, opening hours, how to get here and cancellation terms.", body: '<section class="intro"><h1>31 rue de Saintonge</h1><p>Paris 3<sup>e</sup>. Burgundy door, between the florist and the courtyard.</p></section><section class="facts"><div><h2>Hours</h2><p>Tuesday, Wednesday and Friday: 10:00 – 19:30<br>Thursday: 10:00 – 21:00<br>Saturday: 9:30 – 18:00<br>Closed on Sunday and Monday</p></div><div><h2>Getting here</h2><p>Metro Filles du Calvaire (line 8), three minutes away. There is a 6 cm step at the door; we have a ramp, just ring.</p></div><div><h2>Cancelling</h2><p>Free up to 24 hours before. After that we keep half the price. If you are a quarter of an hour late, we shorten the blow-dry.</p></div><div><h2>Paying</h2><p>Card, cash, gift vouchers. No cheques.</p></div></section>' },
    "/book": {
      title: "Book a cut",
      description: "Choose a service and a time.",
      body: `<section class="intro"><h1>Book a cut</h1><p>Choose the service first, then one of the free times. We confirm by message.</p></section><form class="booking"><fieldset><legend>Service</legend>${list(bobServices, (service, index) => `<label><input type="radio" name="serviceID" value="${service.serviceID}" ${["checked"][index] ?? ""}><span>${service.name}<small>${service.price}, ${service.minutes} min</small></span></label>`)}</fieldset><fieldset data-first hidden><legend>Is it your first colour ever?</legend><label><input type="radio" name="firstTime" value="yes"><span>Yes<small>A free skin test comes 48 hours before</small></span></label><label><input type="radio" name="firstTime" value="no"><span>No<small>I had a colour before</small></span></label></fieldset><fieldset data-slots><legend>Free times</legend></fieldset><label class="field">Your name<input name="name" autocomplete="name" required maxlength="80"></label><label class="field">Your phone number or e-mail<input name="contact" autocomplete="tel" required></label><button class="button" type="submit">Ask for this time</button><p role="status" data-status></p></form>`,
    },
  }),
  look: { theme: "blush", ...themeStyles.blush, displayName: "Cleo", format: "teaser", teaser: "Bob or layers? Let’s talk about it.", welcome: "Hello, I’m Cleo, the AI assistant of bob studio. Cut, colour or opening hours: tell me what you are after.", translations: { fr: { teaser: "Carré ou dégradé ? Parlons-en.", welcome: "Bonjour, je suis Cleo, l’assistante IA de bob studio. Coupe, couleur ou horaires : dites-moi ce que vous cherchez.", starterQuestions: ["Quelle coupe demande le moins d’entretien ?", "Combien coûte un balayage ?", "Une place libre cette semaine ?"] } }, starterQuestions: ["Which cut needs the least upkeep?", "How much is a balayage?", "Any free slot this week?"], helpURL: "tel:+33199002714" },
  facts: () => ({ "The salon": bobCalendar.openNow() }),
  rules: "Under 26, 20% off from Tuesday to Thursday.",
  knowledge: {
    "menu.md": `# bob studio menu\n\nWash and blow-dry included. Under 26: 20% off, Tuesday to Thursday.\n\n${list(groups, (group) => list(group.services, (service) => `## ${service.name}\n\n${service.price}, ${service.minutes}. Holds ${service.weeks} weeks. ${service.note}\n\n`))}`,
    "salon.md": `# The salon\n\n## Address\n\n31 rue de Saintonge, Paris 3e. Metro Filles du Calvaire, line 8. Phone +33 1 99 00 27 14.\n\n## Opening hours\n\nTuesday, Wednesday, Friday: 10:00 to 19:30. Thursday: 10:00 to 21:00. Saturday: 9:30 to 18:00. Closed on Sunday and Monday.\n\n## Cancelling\n\nFree up to 24 hours before. After that, half the price is due.\n\n## Skin test\n\nRequired 48 hours before a first colour. Free, five minutes.\n\n## Team\n\n${list(team, ([name, text]) => `- ${name}: ${text}\n`)}`,
  },
};
