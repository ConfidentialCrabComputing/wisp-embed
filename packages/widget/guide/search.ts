import { documents } from "./documents.js";
import { businesses, tools } from "./places.js";
import { plain, sectionsOf } from "./reader.js";
import { journeys } from "./scenarios.js";

interface Entry {
  kind: string;
  title: string;
  href: string;
  text: string;
}

export interface Found {
  kind: string;
  title: string;
  href: string;
  extract: string;
}

const most = 14;
const before = 50;
const shownCharacters = 150;

function entries(): Entry[] {
  return [
    ...businesses.flatMap((business) => [
      { kind: "Site", title: business.name, href: business.site, text: business.about },
      { kind: "Back-office", title: business.name, href: business.office, text: `${business.about} ${business.people}` },
    ]),
    ...tools.map((tool) => ({ kind: "Outil", title: tool.name, href: tool.address, text: tool.about })),
    ...journeys.flatMap((journey) => journey.scenarios.map((scenario) => ({ kind: "Test", title: scenario.title, href: `/tester#${scenario.key}`, text: [journey.title, scenario.say, ...scenario.steps, scenario.expect].filter(Boolean).join(" ") }))),
    ...documents.flatMap((guide) =>
      sectionsOf(guide).map((section) => {
        let title = guide.title;
        if (section.anchor) {
          title = `${guide.title} › ${section.heading}`;
        }
        return { kind: "Texte", title, href: [`/lire/${guide.documentID}`, section.anchor].filter(Boolean).join("#"), text: section.text.trim() };
      }),
    ),
  ];
}

/** What holds every word asked, first by its title and by what can be opened. Documents are read again each time, so that they are never old. */
export function search(asked: string): Found[] {
  const words = plain(asked).split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [];
  }
  const scored = entries().flatMap((entry) => {
    const [title, text] = [plain(entry.title), plain(entry.text)];
    if (!words.every((word) => title.includes(word) || text.includes(word))) {
      return [];
    }
    const score = words.filter((word) => title.includes(word)).length * 4 + Number(entry.kind !== "Texte") * 2;
    const at = Math.max(0, text.indexOf(words[0] ?? "") - before);
    const extract = entry.text.normalize("NFC").slice(at, at + shownCharacters);
    return [{ score, found: { kind: entry.kind, title: entry.title, href: entry.href, extract } }];
  });
  return scored
    .sort((left, right) => right.score - left.score)
    .slice(0, most)
    .map((entry) => entry.found);
}
