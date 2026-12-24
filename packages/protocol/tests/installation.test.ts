import { expect, it } from "vitest";
import { defaultPresentation, presentationSchema } from "../src/installation.js";

const presentation = defaultPresentation("Kit");

it("reads a presentation that was stored before translations existed", () => {
  const { translations, ...stored } = presentation;
  expect(translations).toEqual({});
  expect(presentationSchema.parse(stored)).toEqual(presentation);
});

it("keeps the texts of a translation, and refuses what does not belong there", () => {
  const fr = { welcome: "Bonjour", starterQuestions: ["Est-ce en stock ?"] };
  expect(presentationSchema.parse({ ...presentation, translations: { fr } }).translations).toEqual({ fr });
  for (const translations of [{ de: fr }, { fr: { accent: "#ffffff" } }, { fr: { starterQuestions: ["a", "b", "c", "d", "e"] } }, { fr: { teaser: "a".repeat(121) } }]) {
    expect(presentationSchema.safeParse({ ...presentation, translations }).success).toBe(false);
  }
});
