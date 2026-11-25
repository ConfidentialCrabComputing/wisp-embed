import { describe, expect, it } from "vitest";
import { embeddedText, splitSections } from "../src/knowledgeSplit.js";
import type { Passage, PassageBudget } from "../src/knowledgeSplit.js";

function wordTokens(text: string): number {
  return 2 + text.split(/\s+/).filter(Boolean).reduce((sum, word) => sum + Math.ceil(word.length / 4), 0);
}

function budget(change: Partial<PassageBudget> = {}): PassageBudget {
  return { measure: wordTokens, maxTokens: 64, maxCharacters: 400, targetWords: 30, ...change };
}

function words(count: number, word = "word"): string {
  return Array.from({ length: count }, () => word).join(" ");
}

function withinBudget(passages: Passage[], limits: PassageBudget): void {
  for (const passage of passages) {
    const text = embeddedText(passage);
    expect(text.length).toBeLessThanOrEqual(limits.maxCharacters);
    expect(limits.measure(text)).toBeLessThanOrEqual(limits.maxTokens);
  }
}

describe("splitting sections into passages", () => {
  it("packs paragraphs toward the target word count without ever crossing a section", async () => {
    const sections = [
      { headingPath: ["Billing"], paragraphs: [words(10), words(10), words(10), words(10)] },
      { headingPath: ["Billing", "Refunds"], paragraphs: [words(5)] },
    ];
    const passages = await splitSections(sections, budget());
    expect(passages.map((passage) => [passage.headingPath, passage.text.split(/\s+/).length])).toEqual([
      [["Billing"], 30],
      [["Billing"], 10],
      [["Billing", "Refunds"], 5],
    ]);
    expect(passages[0]?.text).toBe([words(10), words(10), words(10)].join("\n\n"));
    expect(embeddedText(passages[2] as Passage)).toBe(`Billing > Refunds\n${words(5)}`);
    expect(embeddedText({ headingPath: [], text: "alone" })).toBe("alone");
  });

  it("cuts a long paragraph at sentences, then words, then the longest prefix that fits, keeping every character", async () => {
    const sentences = Array.from({ length: 12 }, (_, index) => `Sentence ${index} ${words(8, "long")}.`).join(" ");
    const unbroken = "x".repeat(5_000);
    const limits = budget();
    const passages = await splitSections([{ headingPath: ["Guide"], paragraphs: [sentences, unbroken] }], limits);
    withinBudget(passages, limits);
    expect(passages.length).toBeGreaterThan(10);
    expect(passages.map((passage) => passage.text).join("").replace(/\s+/g, "")).toBe(`${sentences}${unbroken}`.replace(/\s+/g, ""));
  });

  it("keeps a passage within the character budget even when its tokens would fit", async () => {
    const limits = budget({ maxTokens: 10_000, targetWords: 10_000, maxCharacters: 120 });
    const passages = await splitSections([{ headingPath: [], paragraphs: [words(200, "abc")] }], limits);
    withinBudget(passages, limits);
    expect(passages.map((passage) => passage.text).join(" ").replace(/\s+/g, " ")).toBe(words(200, "abc"));
  });

  it("keeps only the deepest heading, cut to a quarter of the budget, when the heading path is too long", async () => {
    const longHeadings = ["Chapter ".repeat(40), "Section ".repeat(40), `Deepest ${"title ".repeat(60)}`];
    const limits = budget();
    const passages = await splitSections([{ headingPath: longHeadings, paragraphs: [words(5)] }], limits);
    expect(passages).toHaveLength(1);
    const [heading] = passages[0]?.headingPath ?? [];
    expect(passages[0]?.headingPath).toHaveLength(1);
    expect(heading?.startsWith("Deepest")).toBe(true);
    expect(heading?.length).toBeLessThanOrEqual(limits.maxCharacters / 4);
    withinBudget(passages, limits);
  });

  it("measures a whole passage near the limit, so a counter that is not additive still never overflows", async () => {
    const penalty = (text: string) => wordTokens(text) + 4 * (text.match(/\n\n/g)?.length ?? 0);
    const limits = budget({ measure: penalty, maxTokens: 40, targetWords: 1_000 });
    const passages = await splitSections([{ headingPath: [], paragraphs: Array.from({ length: 12 }, () => words(4, "abcd")) }], limits);
    withinBudget(passages, limits);
    expect(passages.length).toBeGreaterThan(1);
  });

  it("never cuts an emoji in half, and keeps words of one paragraph apart with spaces", async () => {
    const limits = budget();
    const emoji = await splitSections([{ headingPath: ["Faces"], paragraphs: [`a${"😀".repeat(1_500)}`] }], limits);
    withinBudget(emoji, limits);
    for (const passage of emoji) {
      expect(passage.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    }
    expect(emoji.map((passage) => passage.text).join("")).toBe(`a${"😀".repeat(1_500)}`);
    const sentence = words(400, "token");
    const split = await splitSections([{ headingPath: [], paragraphs: [sentence] }], budget({ targetWords: 1_000 }));
    expect(split.length).toBeGreaterThan(1);
    expect(split.every((passage) => !passage.text.includes("\n"))).toBe(true);
    expect(split.map((passage) => passage.text).join(" ")).toBe(sentence);
  });

  it("never cuts an emoji in half at the character window either", async () => {
    const limits = budget({ maxTokens: 10_000, targetWords: 10_000 });
    const text = `${"-".repeat(399)}😀${"-".repeat(50)}`;
    const passages = await splitSections([{ headingPath: [], paragraphs: [text] }], limits);
    expect(passages.map((passage) => passage.text.length)).toEqual([399, 52]);
    expect(passages.map((passage) => passage.text).join("")).toBe(text);
  });

  it("cuts a very long paragraph of tiny sentences with few measurements", async () => {
    let measured = 0;
    const counting = (text: string) => {
      measured += 1;
      return wordTokens(text);
    };
    const limits = budget({ measure: counting, maxTokens: 512, maxCharacters: 2_000, targetWords: 300 });
    const huge = "a. ".repeat(200_000).trim();
    const passages = await splitSections([{ headingPath: ["Dots"], paragraphs: [huge] }], limits);
    withinBudget(passages, { ...limits, measure: wordTokens });
    expect(passages.map((passage) => passage.text).join(" ")).toBe(huge);
    expect(measured).toBeLessThan(passages.length * 8);
  });

  it("cuts a very long paragraph of tiny words with few measurements and bounded pieces", async () => {
    let measured = 0;
    const counting = (text: string) => {
      measured += 1;
      return wordTokens(text);
    };
    const limits = budget({ measure: counting, maxTokens: 512, maxCharacters: 2_000, targetWords: 300 });
    const huge = "a ".repeat(250_000).trim();
    const passages = await splitSections([{ headingPath: [], paragraphs: [huge] }], limits);
    withinBudget(passages, { ...limits, measure: wordTokens });
    expect(passages.map((passage) => passage.text).join(" ")).toBe(huge);
    expect(measured).toBeLessThan(passages.length * 8);
  });

  it("lets the event loop run while it splits, and stops once past the passage limit", async () => {
    let ticks = 0;
    const interval = setInterval(() => (ticks += 1), 0);
    const sections = [{ headingPath: [], paragraphs: Array.from({ length: 2_000 }, () => words(20)) }];
    const passages = await splitSections(sections, budget());
    clearInterval(interval);
    expect(ticks).toBeGreaterThan(0);
    expect(passages.length).toBeGreaterThan(1_000);
    expect(await splitSections(sections, budget(), 10)).toHaveLength(11);
  });

  it("gives no passage for no section, and splits deterministically", async () => {
    expect(await splitSections([], budget())).toEqual([]);
    const sections = [{ headingPath: ["A"], paragraphs: [words(50), "x".repeat(900)] }];
    expect(await splitSections(sections, budget())).toEqual(await splitSections(sections, budget()));
  });
});
