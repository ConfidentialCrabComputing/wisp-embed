import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Guide {
  documentID: string;
  group: string;
  title: string;
  about: string;
  path: string;
  /** Where the screenshots named in a report are, and who took them. */
  shots?: { round: string; tester: string };
}

const root = fileURLToPath(new URL("../../..", import.meta.url));
const plans = resolve(root, "../wisp-embed/plans");
export const reports = join(root, "packages/widget/.local/ux");

function report(documentID: string, title: string, about: string, file: string, tester: string): Guide {
  let round = "1";
  if (file.startsWith("round")) {
    round = file.slice("round".length, "round".length + 1);
  }
  return { documentID, group: "Rapports des testeurs", title, about, path: join(reports, file), shots: { round, tester } };
}

function organizationGuides(): Guide[] {
  const folder = join(root, "docs/organizations");
  return readdirSync(folder)
    .filter((file) => file.endsWith(".md") && file !== "index.md")
    .map((file) => {
      const path = join(folder, file);
      const [, title = basename(file, ".md")] = /^#\s+(.+)$/m.exec(readFileSync(path, "utf8")) ?? [];
      return { documentID: `docs-${basename(file, ".md")}`, group: "Documentation des développeurs", title, about: "", path };
    });
}

export const documents: Guide[] = [
  { documentID: "bilan", group: "Où on en est", title: "Bilan UX", about: "Trois passages de testeurs : ce qui est corrigé, ce qui reste.", path: join(plans, "ux-review-personas.md") },
  { documentID: "plan", group: "Où on en est", title: "Plan du produit", about: "Le widget, puis tout l’écosystème d’une entreprise.", path: join(plans, "prd-embed-widget.md") },
  { documentID: "technique", group: "Modes d’emploi", title: "Comment ça marche", about: "Les parties, les contrats, les règles et où ajouter quelque chose.", path: join(root, "docs/embeddable-assistants.md") },
  { documentID: "local", group: "Modes d’emploi", title: "Tout lancer sur une machine", about: "Une commande, les adresses, quoi faire après un changement. Pour les agents.", path: join(root, "docs/local-setup.md") },
  { documentID: "widget", group: "Modes d’emploi", title: "Le widget", about: "Installer, choisir un format, l’API de la page.", path: join(root, "packages/widget/README.md") },
  { documentID: "connecteur", group: "Modes d’emploi", title: "Les back-offices et WordPress", about: "Les règles des cartes, l’extension, les limites.", path: join(root, "packages/connector/README.md") },
  { documentID: "console", group: "Modes d’emploi", title: "La Console", about: "Lancer la Console et ses écrans.", path: join(root, "packages/console/README.md") },
  report("astra-3a", "Astra, 3e passage : boutique et agence", "L’assistant qui agit, avant les corrections.", "round3/astra-1.md", "astra"),
  report("astra-3b", "Astra, 3e passage : les autres métiers", "L’assistant qui agit, avant les corrections.", "round3/astra-2.md", "astra"),
  report("fable-3a", "Fable, 3e passage : boutique et agence", "L’assistant qui agit, avant les corrections.", "round3/fable-1.md", "fable"),
  report("fable-3b", "Fable, 3e passage : les autres métiers", "L’assistant qui agit, avant les corrections.", "round3/fable-2.md", "fable"),
  report("astra-2a", "Astra, 2e passage : boutique et agence", "Après les corrections.", "round2/astra-1.md", "astra"),
  report("astra-2b", "Astra, 2e passage : les autres métiers", "Après les corrections.", "round2/astra-2.md", "astra"),
  report("fable-2a", "Fable, 2e passage : boutique et agence", "Après les corrections.", "round2/fable-1.md", "fable"),
  report("fable-2b", "Fable, 2e passage : les autres métiers", "Après les corrections.", "round2/fable-2.md", "fable"),
  report("astra-1", "Astra, 1er passage", "Avant les corrections.", "astra-1.md", "astra"),
  report("astra-1-wordpress", "Astra, 1er passage : WordPress", "Avant les corrections.", "astra-2-wordpress.md", "astra"),
  report("fable-1", "Fable, 1er passage", "Avant les corrections.", "fable.md", "fable"),
  ...organizationGuides(),
].filter((guide) => existsSync(guide.path));

/** The page of this site for a link written in a document, when it leads to another document of the list. */
export function pageOf(from: Guide, link: string): string | undefined {
  const [file = "", anchor] = link.split("#");
  const target = resolve(dirname(from.path), file);
  const found = documents.find((guide) => relative(guide.path, target) === "");
  if (!found || file === "") {
    return undefined;
  }
  return [`/lire/${found.documentID}`, anchor].filter(Boolean).join("#");
}
