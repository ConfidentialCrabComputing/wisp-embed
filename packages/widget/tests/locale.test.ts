import { defaultPresentation } from "@usewisp/embed-protocol/installation";
import { afterEach, expect, it, vi } from "vitest";
import { readOptions } from "../src/loader/options.js";
import { loaderTexts } from "../src/loader/texts.js";
import { panelTexts } from "../src/panel/panelTexts.js";
import { launcherConfigOf } from "../src/shared/launcherConfig.js";
import { localeOf, textsIn } from "../src/shared/locale.js";

const main = { ...defaultPresentation("Kit"), welcome: "Hello", starterQuestions: ["In stock?"], placeholder: "Ask" };
const fr = { welcome: "Bonjour", starterQuestions: ["En stock ?", "Livraison ?"], teaser: "" };

afterEach(() => vi.restoreAllMocks());

it("follows the browser with auto, and otherwise the choice of the Member", () => {
  expect(["fr", "fr-CA", "FR-be", "en-GB", "de", ""].map((language) => localeOf("auto", language))).toEqual(["fr", "fr", "fr", "en", "en", "en"]);
  expect(localeOf("en", "fr-FR")).toBe("en");
});

it("uses the texts of the language, then the main ones", () => {
  expect(textsIn("fr", main, { fr })).toEqual({ welcome: "Bonjour", starterQuestions: ["En stock ?", "Livraison ?"], teaser: "", placeholder: "Ask", blockTitle: "" });
  expect(textsIn("en", main, { fr })).toMatchObject({ welcome: "Hello", starterQuestions: ["In stock?"] });
  expect(textsIn("fr", main, undefined)).toMatchObject({ welcome: "Hello" });
});

it("draws the closed widget in the language of the browser, and gives that language to the panel", () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("fr-FR");
  const script = document.createElement("script");
  script.dataset.installationId = "11111111-2222-4333-8444-555555555555";
  script.dataset.launcher = JSON.stringify(launcherConfigOf({ ...main, translations: { fr } }));
  document.documentElement.lang = "en";
  expect(readOptions(script)).toMatchObject({ locale: "fr", overrides: { locale: "fr" }, config: { questions: fr.starterQuestions, placeholder: "Ask" } });
  script.dataset.locale = "en";
  expect(readOptions(script)).toMatchObject({ locale: "en", overrides: { locale: "en" }, config: { questions: ["In stock?"] } });
});

it("has a French text for every English one", () => {
  const same = ["placeholder", "assistant", "panel", "contact"];
  for (const texts of [loaderTexts, panelTexts]) {
    const english = Object.entries(texts("en"));
    const french: Record<string, string> = { ...texts("fr") };
    expect(Object.keys(french)).toEqual(english.map(([name]) => name));
    expect(english.filter(([name, text]) => !french[name] || (french[name] === text && !same.includes(name)))).toEqual([]);
    expect(english.filter(([name, text]) => /\{\w+\}/.exec(text)?.[0] !== /\{\w+\}/.exec(french[name] ?? "")?.[0])).toEqual([]);
  }
});
