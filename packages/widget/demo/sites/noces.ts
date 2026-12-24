import { themeStyles } from "@usewisp/embed-protocol/themes";
import { list, photo } from "./site.js";
import type { DemoSite } from "./site.js";
import { beds, nocesBusiness } from "../../../connector/demo/noces.js";

const day = [
  ["15:30", "The shuttle leaves Pienza", "Piazza Dante, by the fountain. A second one leaves at 16:00."],
  ["17:00", "The ceremony", "Under the big olive tree. Twenty minutes, promise. The chairs are in the shade."],
  ["18:00", "A drink in the vines", "Spritz, lemonade, and uncle Sandro’s ham."],
  ["20:00", "Dinner", "Long tables of ten under the olive trees, eighty-two chairs. The menu is vegetarian for everyone; tell us about your allergies."],
  ["23:00", "We dance in the barn", "Until 03:00. Bring a cardigan, the night drops to 14 degrees."],
] as const;

const answer = '<a class="button" href="/rsvp">Answer the invitation</a>';

export const noces: DemoSite = {
  key: "noces",
  port: 4513,
  name: "Lea & Theo",
  about: "website of the wedding of Lea and Theo, on 14 September 2027 at Villa Luna, Tuscany",
  mailbox: "margaux@maisonolivier.example",
  fonts: ["cormorant-garamond", "cormorant-garamond/wght-italic.css", "lora"],
  header: '<header class="top"><a class="logo" href="/" aria-label="Lea and Theo, home">L &amp; T</a><nav aria-label="Main"><a href="/the-day">The day</a><a href="/travel">Travel</a><a href="/gifts">Gifts</a></nav><a class="answer" href="/rsvp">RSVP</a></header>',
  footer: '<footer class="bottom"><p class="sign">see you soon</p><p>A question that this site does not settle? Write to Margaux at Maison Olivier, who plans the day: <a href="mailto:margaux@maisonolivier.example">margaux@maisonolivier.example</a></p></footer>',
  business: nocesBusiness,
  pages: () => ({
    "/": {
      title: "14 September 2027",
      description: "Lea and Theo are getting married on 14 September 2027 at Villa Luna, Tuscany.",
      body: `<section class="hero">${photo("nocesHero", "Long table set under the olive trees, facing the hills of Tuscany")}<div><p class="date">14 September 2027</p><h1>Lea &amp; Theo</h1><p>Join us for an evening among the olive trees at Villa Luna, Tuscany.</p>${answer}</div></section>
<section class="letter"><p>We met on a train that was four hours late. We have been early for everything since. <em>This time, we would like you there too.</em></p><p class="aside">Yes, it is a Tuesday. The villa was free, and nobody works on a Wednesday after a wedding.</p></section>
<section class="sky"><h2>From daylight to dark</h2><ol>${list(day, ([hour, title, text]) => `<li><time>${hour}</time><div><h3>${title}</h3><p>${text}</p></div></li>`)}</ol></section>`,
    },
    "/the-day": { title: "The day", description: "The programme, what to wear, children and food.", body: `<section class="page"><h1>The day</h1></section><section class="sky first"><ol>${list(day, ([hour, title, text]) => `<li><time>${hour}</time><div><h3>${title}</h3><p>${text}</p></div></li>`)}</ol></section><section class="page notes"><div><h2>What to wear</h2><p>Dressed up, but able to breathe: linen, long dresses, a jacket you can drop. Skip thin heels, it all happens on grass and gravel. White is taken.</p></div><div><h2>Children</h2><p>They are welcome. Giulia looks after them from 19:00 to midnight in the small house, with pizza and mattresses.</p></div><div><h2>Photos</h2><p>No phones during the ceremony. After that, go ahead.</p></div></section>` },
    "/travel": { title: "Travel and beds", description: "Plane, train, shuttle and rooms.", body: `<section class="page"><h1>Travel and beds</h1><p>Villa Luna is nine kilometres from Pienza, at the end of a white road.</p></section><section class="duo">${photo("nocesWindow", "Open window on a balcony with flowers")}<div><h2>By plane</h2><p>Florence is 1 h 50 away by road, Rome 2 h 20. Sharing a car costs less than a taxi.</p><h2>By train</h2><p>Chiusi station, then forty minutes by road. Theo is organising cars: give your arrival time in your answer.</p><h2>The shuttle</h2><p>It leaves Pienza at 15:30 and at 16:00. It goes back at 00:30, 02:00 and 03:15. It is free, no booking needed.</p></div></section><section class="page"><h2>Where to sleep</h2><dl>${list(beds, ([name, place, text]) => `<div><dt>${name}</dt><dd><b>${place}</b>${text}</dd></div>`)}</dl></section>` },
    "/gifts": { title: "Gifts", description: "No list, or almost.", body: `<section class="duo gift">${photo("nocesStems", "Freshly cut stems on paper")}<div><h1>Coming is enough.</h1><p>Many of you are taking a plane and two days off. That is already huge.</p><p>If you really want to give something, we are planting olive trees on the lower field. A tree costs €40, and it will carry your name on a zinc tag.</p><p>Write to Margaux to choose one.</p></div></section>` },
    "/rsvp": { title: "RSVP", description: "Tell us if you are coming, before 1 June 2027.", body: '<section class="page"><h1>Are you coming?</h1><p>Answer before 1 June 2027. After that, the caterer counts the chairs.</p></section><form class="reply"><label>Your first and last name<input name="names" autocomplete="name" required></label><label>Who comes with you? Their names<input name="companions" maxlength="300"></label><label>An allergy, a diet, and for whom<textarea name="diet" rows="2" maxlength="400"></textarea></label><label>Your arrival, if you know it<input name="arrival" maxlength="120"></label><label>Anything else<textarea name="message" rows="2" maxlength="600"></textarea></label><label>Your e-mail or phone number<input name="contact" autocomplete="email" required></label><div><button class="button" type="submit" value="yes">Yes, we’re coming</button><button class="button quiet" type="submit" value="no">Sadly, no</button></div><p role="status" data-status></p></form>' },
  }),
  look: { theme: "olive", ...themeStyles.olive, displayName: "Olive", format: "bar", placeholder: "What to wear, shuttle, rooms…", welcome: "Hello, I’m Olive, Lea and Theo’s AI assistant. I know the programme, the shuttle and the rooms.", translations: { fr: { placeholder: "Tenue, navette, chambres…", welcome: "Bonjour, je suis Olive, l’assistante IA de Lea et Theo. Je connais le programme, la navette et les chambres.", starterQuestions: ["Comment s’habiller ?", "Comment venir depuis Florence ?", "Je veux répondre à l’invitation"] } }, starterQuestions: ["What should I wear?", "How do I get there from Florence?", "I’d like to RSVP"], helpURL: "mailto:margaux@maisonolivier.example" },
  rules: "Never say who else is invited.",
  knowledge: {
    "programme.md": `# 14 September 2027\n\nWedding of Lea and Theo, Villa Luna, 9 km from Pienza, Tuscany. It is a Tuesday.\n\n${list(day, ([hour, title, text]) => `## ${hour}: ${title}\n\n${text}\n\n`)}## What to wear\n\nDressed up but able to breathe: linen, long dresses, a light jacket. No thin heels, the ground is grass and gravel. No white.\n\n## Children\n\nWelcome. Giulia looks after them from 19:00 to midnight, with pizza and mattresses.\n\n## Answer\n\nBefore 1 June 2027.\n`,
    "travel.md": `# Travel and beds\n\n## Plane\n\nFlorence: 1 h 50 by road. Rome: 2 h 20.\n\n## Train\n\nChiusi station, then forty minutes by road.\n\n## Shuttle\n\nLeaves Pienza, Piazza Dante, at 15:30 and 16:00. Goes back at 00:30, 02:00 and 03:15. Free.\n\n## Rooms\n\n${list(beds, ([name, place, text]) => `- ${name} (${place}): ${text}\n`)}\n## Gifts\n\nNo list. Planting an olive tree costs €40. Contact: margaux@maisonolivier.example.\n`,
  },
};
