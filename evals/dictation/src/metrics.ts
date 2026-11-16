import { normalize, referenceVariants, units } from "./normalization.js";
import type { ClipLanguage } from "./normalization.js";

export interface ClipScore {
  normalizedReference: string;
  normalizedHypothesis: string;
  errors: number;
  referenceLength: number;
  errorRate: number | null;
  hallucinated: boolean;
}

export function editDistance(reference: string[], hypothesis: string[]): number {
  let previous = Array.from({ length: hypothesis.length + 1 }, (_, index) => index);
  for (let row = 1; row <= reference.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= hypothesis.length; column += 1) {
      let substitution = 1;
      if (reference[row - 1] === hypothesis[column - 1]) {
        substitution = 0;
      }
      current.push(Math.min((previous[column] ?? 0) + 1, (current[column - 1] ?? 0) + 1, (previous[column - 1] ?? 0) + substitution));
    }
    previous = current;
  }
  return previous[hypothesis.length] ?? 0;
}

export function scoreClip(reference: string, hypothesis: string, language: ClipLanguage): ClipScore {
  const normalizedHypothesis = normalize(hypothesis, language);
  const hypothesisUnits = units(normalizedHypothesis, language);
  const variants = referenceVariants(reference).map((variant) => {
    const normalized = normalize(variant, language);
    return { normalized, errors: editDistance(units(normalized, language), hypothesisUnits) };
  });
  const closest = variants.reduce((best, variant) => {
    if (variant.errors < best.errors) {
      return variant;
    }
    return best;
  });
  const referenceLength = units(variants[0]?.normalized ?? "", language).length;
  let errorRate: number | null = null;
  if (referenceLength > 0) {
    errorRate = closest.errors / referenceLength;
  }
  return {
    normalizedReference: closest.normalized,
    normalizedHypothesis,
    errors: closest.errors,
    referenceLength,
    errorRate,
    hallucinated: referenceLength === 0 && hypothesisUnits.length > 0,
  };
}
