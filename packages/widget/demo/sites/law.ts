import { lawBusiness, lawCalendar } from "../../../connector/demo/law.js";
import { limits } from "../../../connector/demo/lawLimits.js";
import type { LawArea, LawLetter } from "../../../connector/src/packs/lawFirm.js";
import { isoDate, spokenDate } from "../../../connector/node/business.js";
import { list, photo } from "./site.js";
import type { DemoSite } from "./site.js";

const phone = "+33 4 65 71 18 40";

const letters: { key: LawLetter; label: string; ask: string; area: LawArea }[] = [
  { key: "dismissal", label: "Dismissal letter", ask: "Press the day the letter reached you.", area: "work" },
  { key: "judgment", label: "Judgment", ask: "Press the day it was delivered to you.", area: "family" },
  { key: "homePurchase", label: "Promise to buy", ask: "Press the day the signed copy was first brought to you.", area: "home" },
  { key: "hiddenDefect", label: "Hidden defect", ask: "Press the day you found it.", area: "home" },
  { key: "death", label: "Estate", ask: "Press the day of the death.", area: "estates" },
];

const areas: { key: LawArea; name: string; line: string; questions: string[]; who: string }[] = [
  { key: "work", name: "Work", line: "Dismissals, unpaid hours, harassment, contracts to read before you sign.", questions: ["I was dismissed. Was the procedure right?", "My employer owes me overtime.", "They offer me an agreement to leave. Should I sign?"], who: "Élodie Ferrand" },
  { key: "home", name: "Home", line: "Deposits, damp, noisy works, a purchase that turns out wrong.", questions: ["The landlord keeps my deposit.", "The seller hid a leak from us.", "Our builder left in the middle of the job."], who: "Élodie Ferrand" },
  { key: "family", name: "Family", line: "Separation, children, maintenance. We look for an agreement first.", questions: ["We both agree to divorce. What now?", "He wants to move away with the children.", "The maintenance no longer fits what I earn."], who: "Tunde Adeyemi" },
  { key: "estates", name: "Estates", line: "Wills, inheritance between siblings, the return to file in six months.", questions: ["My brother lives in the house we inherited.", "There is no will. Who gets what?", "Can I refuse an inheritance?"], who: "Tunde Adeyemi" },
];

const fees: [string, string, string][] = [
  ["Phone call", "Free", "Fifteen minutes, to know if you need a lawyer at all."],
  ["First meeting", "€120", "One hour, tax included. We take it off the bill if we go on together."],
  ["Hourly rate", "€210", "Before VAT. You get the list of hours with every invoice."],
  ["Formal letter", "€250", "Before VAT. Often it is enough."],
  ["Divorce by agreement", "€1,800", "Before VAT, for one spouse. Each spouse has a lawyer."],
  ["Estate tax return", "from €900", "Before VAT. The price is fixed once we have seen the papers."],
];

const papers: [string, string][] = [
  ["The letter that brings you", "With its envelope: the postmark can prove a date."],
  ["What you signed", "Contract, lease, promise to buy, last agreement."],
  ["What you wrote to each other", "Messages and e-mails, printed, the oldest first."],
  ["Your insurance policies", "Home or car cover often pays for a lawyer."],
];

const counter = `<section class="counter" data-counter aria-label="Count the days you have left"><div class="tabs" role="group" aria-label="What happened?">${list(letters, (letter, index) => `<button type="button" data-letter="${letter.key}" data-area="${letter.area}" data-ask="${letter.ask}" aria-pressed="${index === 0}">${letter.label}</button>`)}</div><div class="sheet"><div class="calendar"><div class="month"><button type="button" data-move="-1" aria-label="Month before">←</button><strong data-month></strong><button type="button" data-move="1" aria-label="Month after">→</button></div><div class="weekdays" aria-hidden="true">${list(["M", "T", "W", "T", "F", "S", "S"], (day) => `<span>${day}</span>`)}</div><div class="days" data-days></div></div><div class="result" data-result role="status"><p class="ask" data-ask-line>${letters[0]?.ask ?? ""}</p></div></div></section>`;

const folders = `<section class="folders"><h2>Four kinds of trouble. No others.</h2><p>We send you to a colleague for the rest, with a name and a number.</p><div>${list(areas, (area) => `<article data-area="${area.key}"><h3>${area.name}</h3><div><p>${area.line}</p><ul>${list(area.questions, (question) => `<li>${question}</li>`)}</ul><a href="/book?area=${area.key}">See ${area.who}</a></div></article>`)}</div></section>`;

const feeTable = `<dl class="fees">${list(fees, ([name, price, note]) => `<div><dt>${name}</dt><dd><strong>${price}</strong><span>${note}</span></dd></div>`)}</dl>`;

const booking = `<form class="booking"><input type="hidden" name="letter"><input type="hidden" name="receivedOn"><p class="carried" data-carried hidden></p><fieldset><legend>What do you need?</legend><label><input type="radio" name="serviceID" value="firstMeeting" checked><span>First meeting<small>One hour, €120</small></span></label><label><input type="radio" name="serviceID" value="phoneCall"><span>Phone call<small>Fifteen minutes, free</small></span></label></fieldset><fieldset><legend>About</legend>${list(areas, (area, index) => `<label><input type="radio" name="area" value="${area.key}" ${["checked"][index] ?? ""}><span>${area.name}</span></label>`)}</fieldset><fieldset class="slots" data-slots><legend>Free times</legend></fieldset><label class="field">Your first and last name<input name="name" autocomplete="name" required maxlength="80"></label><label class="field">The other side, if there is one<input name="otherSide" maxlength="120" aria-describedby="why"><small id="why">A person or a company. We check that we do not already work for them, before you tell us anything.</small></label><label class="field">Your e-mail or phone number<input name="contact" autocomplete="email" required></label><button class="button" type="submit">Ask for this time</button><p class="status" role="status" data-status></p></form>`;

export const law: DemoSite = {
  key: "law",
  port: 4516,
  name: "Ferrand Adeyemi",
  about: "law firm for work, home, family and estates, in Lyon, France",
  mailbox: "hello@ferrandadeyemi.example",
  fonts: ["hepta-slab", "libre-franklin"],
  header: `<header class="top"><a class="logo" href="/">Ferrand Adeyemi</a><nav aria-label="Main"><a href="/what-we-do">What we do</a><a href="/time-limits">Time limits</a><a href="/fees">Fees</a><a href="/first-meeting">First meeting</a></nav><a class="call" href="tel:+33465711840">${phone}</a></header>`,
  footer: `<footer class="bottom"><p><strong>Ferrand Adeyemi, lawyers</strong><br>14 rue de la Charité, 69002 Lyon<br>Third floor, with a lift</p><p>Monday – Thursday, 9:00 – 18:30<br>Friday, 9:00 – 17:00</p><p><a href="tel:+33465711840">${phone}</a><br><a href="mailto:hello@ferrandadeyemi.example">hello@ferrandadeyemi.example</a></p><p>We do no criminal law. In police custody, ask the officer for the duty lawyer: you can have one from the first minute.</p></footer>`,
  business: lawBusiness,
  pages: () => ({
    "/": {
      title: "Lawyers for work, home, family and estates",
      description: "Two lawyers in Lyon. Count the days you have left, know the price, then decide.",
      body: `<section class="hero"><div><h1>The letter came. The days are counted.</h1><p>Most cases are lost on a date, not on a law. Say what came, press the day, and see how long you have.</p></div>${counter}</section>
${folders}
<section class="split"><div><h2>You know the price before we start</h2><p>We write it down, you sign it, and it does not move without your word.</p><a class="more" href="/fees">See every fee</a></div>${feeTable}</section>
<section class="meeting">${photo("lawTable", "Round wooden table with white chairs, by a window")}<div><h2>The first hour</h2><p>You tell the story once, to the lawyer who will handle it. You leave with three things: what you can do, what it costs, and the date by which you must do it.</p><a class="button" href="/book">Choose a time</a></div></section>`,
    },
    "/what-we-do": { title: "What we do", description: "Work, home, family and estates.", body: folders },
    "/time-limits": {
      title: "Time limits",
      description: "The last day to act after a letter, counted for you.",
      body: `<section class="hero"><div><h1>How long do you have?</h1><p>These are the general rules. A lawyer checks yours before you rely on it: some cases have shorter limits, and a few can be reopened.</p></div>${counter}</section><section class="rules"><h2>The five rules we count with</h2><dl>${list(letters, ({ key, label }) => `<div id="${key}"><dt>${label}</dt><dd><strong>To ${limits[key].what}</strong><span>${limits[key].rule}</span></dd></div>`)}</dl></section>`,
    },
    "/fees": { title: "Fees", description: "What a call, a meeting and an hour cost.", body: `<section class="page"><h1>Fees</h1><p>No surprise and no percentage hidden in a footnote.</p></section><section class="wide">${feeTable}</section><section class="split"><div><h2>When you cannot pay it all</h2></div><div class="text"><p>We take legal aid for work and family cases. Look at your income first, then bring the form: we fill it in with you.</p><p>Many home and car policies pay for a lawyer. Ask your insurer before you ask us.</p><p>You can pay in three parts at no extra cost.</p></div></section>` },
    "/first-meeting": { title: "The first meeting", description: "What to bring, and what you leave with.", body: `<section class="page"><h1>The first meeting</h1><p>One hour, face to face or by video. What you say stays between us, even if you never come back.</p></section><section class="meeting">${photo("lawTypewriter", "Keys of an old typewriter")}<div><h2>What to bring</h2><dl class="papers">${list(papers, ([name, note]) => `<div><dt>${name}</dt><dd>${note}</dd></div>`)}</dl></div></section><section class="split"><div><h2>Before you tell us anything</h2></div><div class="text"><p>Give us the name of the other side. If we already work for them, we cannot hear your story, and we send you to a colleague the same day.</p><p>If you cannot make it, tell us the day before. Later than that, the hour is due.</p><a class="button" href="/book">Choose a time</a></div></section>` },
    "/book": { title: "Choose a time", description: "Ask for a first meeting or a short call.", body: `<section class="page"><h1>Choose a time</h1><p>We check the names, then we confirm by message. It is not an appointment before that.</p></section>${booking}` },
  }),
  look: { displayName: "Colette", font: "manrope", corners: "soft", accent: "#12332b", headerColor: "#b4e0cc", background: "#ffffff", assistantMessage: "#eef6f2", visitorMessage: "#f6d9dd", headerImage: "none", format: "bubble", welcome: "Hello, I’m Colette, the AI assistant of the firm. I count time limits, give our fees and find you a time. I am not a lawyer: keep your story for them.", translations: { fr: { welcome: "Bonjour, je suis Colette, l’assistante IA du cabinet. Je compte les délais, je donne nos tarifs et je trouve un rendez-vous. Je ne suis pas avocate : gardez votre histoire pour eux.", starterQuestions: ["J’ai été licencié. Combien de temps ai-je ?", "Combien coûte le premier rendez-vous ?", "Que dois-je apporter ?"] } }, starterQuestions: ["I was dismissed. How long do I have?", "What does the first meeting cost?", "What should I bring?"], helpURL: "tel:+33465711840" },
  facts: () => ({ Today: spokenDate(isoDate(new Date()), { weekday: "long", day: "numeric", month: "long", year: "numeric" }), "The firm": lawCalendar.openNow() }),
  rules: `The number of the firm is ${phone}. The page can give a count that the visitor made there: use it, and do not ask for the day again. The firm does work, home, family and estates, and nothing else: for the rest, say so and give the bar of Lyon as the place to ask.`,
  knowledge: {
    "fees.md": `# Fees of Ferrand Adeyemi\n\n${list(fees, ([name, price, note]) => `## ${name}\n\n${price}. ${note}\n\n`)}## Help to pay\n\nLegal aid is taken for work and family cases. Many home and car insurance policies pay for a lawyer. Payment in three parts at no extra cost.\n`,
    "firm.md": `# The firm\n\n## Address and hours\n\n14 rue de la Charité, 69002 Lyon, third floor with a lift. Phone ${phone}. Monday to Thursday: 9:00 to 18:30. Friday: 9:00 to 17:00. Closed at the weekend.\n\n## Areas\n\n${list(areas, (area) => `- ${area.name}, with ${area.who}: ${area.line}\n`)}\nThe firm does no criminal law, no tax law and no immigration law. In police custody, ask the officer for the duty lawyer.\n\n## What to bring to the first meeting\n\n${list(papers, ([name, note]) => `- ${name}. ${note}\n`)}\n## Cancelling\n\nFree until the day before. Later than that, the hour is due.\n\n## Conflict of interest\n\nThe firm needs the name of the other side before it hears the story. When it already works for them, it cannot take the case and gives the name of a colleague.\n`,
    "time-limits.md": `# Time limits\n\nGeneral rules. A lawyer checks each case.\n\n${list(letters, ({ key, label }) => `## ${label}\n\nTo ${limits[key].what}: ${limits[key].rule}\n\n`)}`,
  },
};
