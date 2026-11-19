export interface WindowUnit {
  sequence: number;
  bytes: number;
  boundary: boolean;
}

export interface ContextBudget {
  contextTokens: number;
  outputTokens: number;
}

const bytesPerToken = 3;
const imagePatchPixels = 32;
const maxImageTokens = 16_384;

export function estimatedTokens(bytes: number): number {
  return Math.ceil(bytes / bytesPerToken);
}

export function imageWeight(width: number, height: number): number {
  return bytesPerToken * Math.min(Math.ceil(width / imagePatchPixels) * Math.ceil(height / imagePatchPixels), maxImageTokens);
}

function keptBytes(units: WindowUnit[], start: number): number {
  return units.filter((unit) => unit.sequence >= start).reduce((total, unit) => total + unit.bytes, 0);
}

/*
 * Moves the history start forward by about half of what it keeps: to the
 * first boundary (a replayed End User message) at or past the middle of the
 * kept bytes, or to the last boundary when the middle falls in the current
 * exchange. A start on an End User message never splits a tool round, since
 * no message is stored between a round's calls and its results. Answers
 * undefined when no later boundary would drop anything.
 */
export function nextHistoryStart(units: WindowUnit[], start: number): number | undefined {
  const later = units.filter((unit) => unit.sequence >= start);
  const first = later[0]?.sequence ?? start;
  const half = keptBytes(units, start) / 2;
  let dropped = 0;
  for (const unit of later) {
    if (unit.boundary && unit.sequence > first && dropped >= half) {
      return unit.sequence;
    }
    dropped += unit.bytes;
  }
  return later.filter((unit) => unit.boundary && unit.sequence > first).at(-1)?.sequence;
}

/*
 * Keeps the stored history start while the estimated request fits the
 * model's context less the output reserve, and otherwise halves the kept
 * history until it does. Answers undefined when even the current exchange
 * alone does not fit.
 */
export function fittingHistoryStart(units: WindowUnit[], fixedBytes: number, budget: ContextBudget, storedStart: number): number | undefined {
  const fits = (start: number) => estimatedTokens(fixedBytes + keptBytes(units, start)) <= budget.contextTokens - budget.outputTokens;
  let start: number | undefined = storedStart;
  while (start !== undefined && !fits(start)) {
    start = nextHistoryStart(units, start);
  }
  return start;
}
