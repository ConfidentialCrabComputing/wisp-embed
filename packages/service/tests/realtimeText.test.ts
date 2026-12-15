import { describe, expect, it } from "vitest";
import { fitToRoom, utf8Length } from "../src/realtimeText.js";

describe("the text of a realtime dictation", () => {
  it("keeps a text that fits its room", () => {
    expect(fitToRoom("Bonjour à tous", 64, "fr")).toEqual({ text: "Bonjour à tous", cut: false });
    expect(fitToRoom("é", 2, "fr")).toEqual({ text: "é", cut: false });
  });

  it("cuts at the last word boundary that fits, never inside a word or a character", () => {
    expect(fitToRoom("Créer un lien de paiement", 16, "fr")).toEqual({ text: "Créer un lien ", cut: true });
    expect(fitToRoom("ééé", 5, "fr")).toEqual({ text: "", cut: true });
    expect(fitToRoom("a 😀b", 5, "en")).toEqual({ text: "a ", cut: true });
  });

  it("confirms a text whose cut dropped only spaces or punctuation", () => {
    expect(fitToRoom("Bonjour à tous.\n", 15, "fr")).toEqual({ text: "Bonjour à tous", cut: false });
    expect(fitToRoom("Bonjour à tous encore", 15, "fr")).toEqual({ text: "Bonjour à tous", cut: true });
  });

  it("finds word boundaries in Japanese, which has no spaces", () => {
    const cut = fitToRoom("支払いリンクを作成してください", 20, "ja");
    expect(cut.cut).toBe(true);
    expect(utf8Length(cut.text)).toBeLessThanOrEqual(20);
    expect(cut.text.length).toBeGreaterThan(0);
    expect("支払いリンクを作成してください".startsWith(cut.text)).toBe(true);
  });
});
