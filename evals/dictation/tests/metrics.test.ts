import { describe, expect, it } from "vitest";
import { editDistance, scoreClip } from "../src/metrics.js";
import { normalize, referenceVariants, units, usesCharacters } from "../src/normalization.js";

describe("normalize", () => {
  it("folds case, punctuation and width for space-delimited languages", () => {
    expect(normalize("Send invoice KS-2026-0419, please!", "en")).toBe("send invoice ks 2026 0419 please");
    expect(normalize("Quel a été notre chiffre d'affaires ?", "fr")).toBe("quel a été notre chiffre d affaires");
    expect(normalize("Wie viel Guthaben ÜBER", "de")).toBe("wie viel guthaben über");
    expect(normalize("Сколько  мы ВЕРНУЛИ?", "ru")).toBe("сколько мы вернули");
    expect(normalize("ＡＢＣ　１２３", "en")).toBe("abc 123");
  });

  it("removes every space and punctuation mark for Japanese", () => {
    expect(normalize("先週の 返金額は、いくらですか。", "ja")).toBe("先週の返金額はいくらですか");
    expect(usesCharacters("ja")).toBe(true);
    expect(usesCharacters("en")).toBe(false);
  });

  it("treats silence clips with the default locale", () => {
    expect(normalize("  Thank you. ", "none")).toBe("thank you");
  });
});

describe("units", () => {
  it("splits words, or code points for Japanese", () => {
    expect(units("", "en")).toEqual([]);
    expect(units("a b", "en")).toEqual(["a", "b"]);
    expect(units("𠮷野家", "ja")).toEqual(["𠮷", "野", "家"]);
  });
});

describe("referenceVariants", () => {
  it("expands every accepted alternative", () => {
    expect(referenceVariants("plain")).toEqual(["plain"]);
    expect(referenceVariants("{3|three} for {a|b}")).toEqual(["3 for a", "3 for b", "three for a", "three for b"]);
  });
});

describe("editDistance", () => {
  it("counts substitutions, insertions and deletions", () => {
    expect(editDistance([], [])).toBe(0);
    expect(editDistance(["a", "b", "c"], ["a", "x", "c", "d"])).toBe(2);
    expect(editDistance(["a", "b"], [])).toBe(2);
    expect(editDistance([], ["a"])).toBe(1);
  });
});

describe("scoreClip", () => {
  it("is perfect for the oracle and total for the null transcript", () => {
    expect(scoreClip("Create a payment link.", "create a payment link", "en").errorRate).toBe(0);
    expect(scoreClip("Create a payment link.", "", "en").errorRate).toBe(1);
  });

  it("does not clamp rates above one", () => {
    expect(scoreClip("yes", "no no no", "en").errorRate).toBe(3);
  });

  it("scores against the closest accepted alternative with the first one as denominator", () => {
    const score = scoreClip("for {450 euros|€450} now", "For €450 now.", "en");
    expect(score).toMatchObject({ errors: 0, normalizedReference: "for € 450 now", referenceLength: 4 });
    expect(scoreClip("{three|3} months", "3 months", "en").referenceLength).toBe(2);
  });

  it("keeps currency and percent signs so a dropped unit costs an error", () => {
    expect(normalize("€450 and 20%", "en")).toBe("€ 450 and 20 %");
    expect(scoreClip("{450 euros|€450}", "450", "en").errors).toBe(1);
  });

  it("uses character error rate for Japanese", () => {
    const score = scoreClip("{10月|十月}の売上", "十月の売り上げ", "ja");
    expect(score.referenceLength).toBe(6);
    expect(score.errors).toBe(2);
  });

  it("flags lexical output on an empty reference as a hallucination", () => {
    expect(scoreClip("", "Thank you for watching!", "none")).toMatchObject({ hallucinated: true, errorRate: null, referenceLength: 0 });
    expect(scoreClip("", " ... ", "none")).toMatchObject({ hallucinated: false, errorRate: null });
  });
});
