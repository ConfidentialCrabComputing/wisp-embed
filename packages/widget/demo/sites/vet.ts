import { list, photo } from "./site.js";
import type { DemoSite } from "./site.js";
import { vetBusiness, vetCalendar } from "../../../connector/demo/vet.js";

interface Animal {
  key: string;
  label: string;
  picture: string;
  alt: string;
  visit: string;
  vaccine: string;
  chip: string;
  neuter: string;
  year: [string, string][];
}

const animals: Animal[] = [
  { key: "dog", label: "A dog", picture: "vetPug", alt: "Pug wrapped in a blanket", visit: "€46", vaccine: "€68", chip: "€72", neuter: "€190 to €390, by weight", year: [["8 weeks", "First vaccine and microchip"], ["12 weeks", "Booster, and worming"], ["16 weeks", "Last booster, and rabies if you travel"], ["6 to 12 months", "Neutering, depending on the breed"]] },
  { key: "cat", label: "A cat", picture: "vetGrey", alt: "Grey cat sitting outside", visit: "€44", vaccine: "€64", chip: "€72", neuter: "€85 for a male, €145 for a female", year: [["8 weeks", "First vaccine and microchip"], ["12 weeks", "Booster, and leukaemia test"], ["16 weeks", "Last booster"], ["5 to 6 months", "Neutering, before the first time outside"]] },
];

const phone = "+33 2 61 91 04 20";
const call = `<a class="button" href="tel:+33261910420">Call ${phone}</a>`;

function animalPanel(animal: Animal, index: number): string {
  return `<div class="animal" data-animal="${animal.key}" ${["", "hidden"][index] ?? "hidden"}>${photo(animal.picture, animal.alt)}<div><dl><div><dt>Consultation</dt><dd>${animal.visit}</dd></div><div><dt>Yearly vaccine, visit included</dt><dd>${animal.vaccine}</dd></div><div><dt>Microchip</dt><dd>${animal.chip}</dd></div><div><dt>Neutering</dt><dd>${animal.neuter}</dd></div></dl><h3>Their first year</h3><ol>${list(animal.year, ([age, text]) => `<li><b>${age}</b><span>${text}</span></li>`)}</ol></div></div>`;
}

const chooser = `<section class="chooser"><h2>Who are you bringing?</h2><div class="choices" role="group" aria-label="Animal">${list(animals, (animal, index) => `<button type="button" data-choose="${animal.key}" aria-pressed="${index === 0}">${animal.label}</button>`)}</div>${list(animals, animalPanel)}</section>`;

const signs = ["They struggle to breathe, or their gums are white or blue", "They try to vomit and nothing comes, and their belly swells", "A male cat goes to the litter tray and cannot pee", "They swallowed chocolate, grapes, medicine or rat poison", "They have a seizure, or cannot stand any more"];

export const vet: DemoSite = {
  key: "vet",
  port: 4515,
  name: "Linden Vet Clinic",
  about: "veterinary clinic for dogs and cats, in Angers, France",
  mailbox: "hello@lindenvet.example",
  fonts: ["bricolage-grotesque", "instrument-sans"],
  header: `<div class="alert">An emergency at night or on a Sunday? <a href="/emergencies">See what to do</a></div><header class="top"><a class="logo" href="/">Linden Vet Clinic</a><nav aria-label="Main"><a href="/care">Care and prices</a><a href="/advice/puppy">A new puppy</a><a href="/emergencies">Emergencies</a></nav><a class="call" href="tel:+33261910420">${phone}</a></header>`,
  footer: `<footer class="bottom"><p><strong>Linden Vet Clinic</strong><br>8 rue des Tilleuls, 49000 Angers</p><p>Monday – Friday, 8:30 – 19:00<br>Saturday, 9:00 – 13:00</p><p><a href="tel:+33261910420">${phone}</a><br><a href="mailto:hello@lindenvet.example">hello@lindenvet.example</a></p></footer>`,
  business: vetBusiness,
  pages: () => ({
    "/": {
      title: "Vets for dogs and cats, in Angers",
      description: "Two vets, written prices and twenty-five-minute consultations, in Angers.",
      body: `<section class="hero"><div><h1>We take the time to calm them down.</h1><p>Twenty-five minutes for each consultation, one waiting room for cats, another for dogs. And the prices are in writing.</p>${call}</div>${photo("vetPuppy", "Black puppy sitting on a wooden floor, looking up")}</section>
${chooser}
<section class="rooms">${photo("vetHusky", "Dog in a harness, in profile")}<div><h2>Scared to come in? Wait in the car.</h2><p>Call when you arrive. We come and get you when the room is ready, and they meet nobody on the way.</p><p>For a cat, cover the carrier with a towel. Put it up high, never on the floor.</p></div></section>`,
    },
    "/care": { title: "Care and prices", description: "Prices of consultations, vaccines and neutering.", body: `<section class="head"><h1>Care and prices</h1><p>A written quote before any operation. Pay in three parts at no extra cost from €150.</p></section>${chooser}<section class="head"><h2>Insurance</h2><p>We fill in the claim form with you. The clinic does not advance refunds.</p></section>` },
    "/emergencies": { title: "Emergencies", description: "The signs that cannot wait, and who to call.", body: `<section class="head urgent"><h1>These signs cannot wait</h1><ul>${list(signs, (sign) => `<li>${sign}</li>`)}</ul>${call}</section><section class="head"><h2>When the clinic is closed</h2><p>The same number goes to the Angers duty vet, all night and on Sundays. An out-of-hours consultation costs €98.</p><h2>While you wait</h2><p>Do not make them vomit, and give them no human medicine. Paracetamol kills cats. Keep the packaging of what they swallowed.</p></section>` },
    "/advice/puppy": { title: "A new puppy", description: "The first week, day by day.", body: `<article class="advice"><h1>A new puppy</h1>${photo("vetPlaid", "Pug under a tartan blanket, in the woods")}<h2>The first night</h2><p>Put the basket in your bedroom. They will cry: it is the first night without their mother. They settle in three or four days.</p><h2>What they eat</h2><p>Keep the breeder’s brand for a week, then change over seven days by mixing. Three meals a day until four months.</p><h2>Going out before the vaccines are done</h2><p>Yes, from eight weeks, in clean places and with vaccinated dogs. Avoid dog parks until the last booster. Being afraid of everything, later on, is a more common problem than the disease.</p><h2>The first visit</h2><p>Book it within the week. Bring their health book and a stool from that morning, in a bag.</p></article>` },
  }),
  look: { displayName: "Tilou", font: "dmSans", corners: "rounder", accent: "#ffcf3f", headerColor: "#1d3fbb", background: "#ffffff", assistantMessage: "#eaf0ff", visitorMessage: "#ffe89a", headerImage: "none", format: "side", welcome: "Hello, I’m Tilou, the clinic’s AI assistant. Prices, vaccines, first visit: ask me. In an emergency, call +33 2 61 91 04 20.", translations: { fr: { welcome: "Bonjour, je suis Tilou, l’assistant IA de la clinique. Prix, vaccins, première visite : demandez-moi. En cas d’urgence, appelez le +33 2 61 91 04 20.", starterQuestions: ["Quels vaccins pour un chiot ?", "Combien coûte une stérilisation ?", "Est-ce une urgence ?"] } }, starterQuestions: ["Which vaccines does a puppy need?", "How much is neutering?", "Is this an emergency?"], helpURL: "tel:+33261910420" },
  facts: () => ({ "The clinic": vetCalendar.openNow(), "Phone, the same day and night": phone, "Who answers when the clinic is closed": "The duty vet in Angers, who says where to go. The clinic itself is locked." }),
  questions: (path) => {
    if (path === "/emergencies") {
      return { en: [], fr: [] };
    }
    return undefined;
  },
  rules: `You give no diagnosis and no dose of any medicine. As soon as a sign of emergency appears, the first sentence asks the person to call right away: ${phone}. Then say who answers at this moment, from the facts given by the site, and where not to go.`,
  knowledge: {
    "prices.md": `# Linden Vet Clinic prices\n\n${list(animals, (animal) => `## ${animal.label}\n\nConsultation: ${animal.visit}. Yearly vaccine, visit included: ${animal.vaccine}. Microchip: ${animal.chip}. Neutering: ${animal.neuter}.\n\nFirst year:\n\n${list(animal.year, ([age, text]) => `- ${age}: ${text}\n`)}\n`)}## Payment\n\nWritten quote before any operation. Three parts at no extra cost from €150. Nights and Sundays: €98.\n`,
    "emergencies.md": `# Emergencies\n\nCall ${phone}, day and night. At night and on Sundays the number goes to the Angers duty vet.\n\n${list(signs, (sign) => `- ${sign}\n`)}\nDo not make them vomit. No human medicine. Paracetamol kills cats.\n\n## Opening hours\n\nMonday to Friday: 8:30 to 19:00. Saturday: 9:00 to 13:00. 8 rue des Tilleuls, Angers.\n`,
  },
};
