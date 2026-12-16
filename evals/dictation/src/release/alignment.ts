export interface AlignedErrors {
  errors: number[];
  total: number;
}

/*
 * Aligns hypothesis units to reference units with the minimal edit script
 * and charges each error to a reference position: a substitution or a
 * deletion to its own reference unit, an insertion to the reference unit
 * before it (the first unit for insertions at the start). The per-position
 * counts sum to the edit distance, so any window of reference positions gets
 * its own error count from one global alignment.
 */
export function alignErrors(reference: string[], hypothesis: string[]): AlignedErrors {
  const columns = hypothesis.length + 1;
  const table = new Uint32Array((reference.length + 1) * columns);
  for (let column = 0; column < columns; column += 1) {
    table[column] = column;
  }
  for (let row = 1; row <= reference.length; row += 1) {
    table[row * columns] = row;
    for (let column = 1; column < columns; column += 1) {
      let substitution = 1;
      if (reference[row - 1] === hypothesis[column - 1]) {
        substitution = 0;
      }
      const above = (table[(row - 1) * columns + column] ?? 0) + 1;
      const left = (table[row * columns + column - 1] ?? 0) + 1;
      const diagonal = (table[(row - 1) * columns + column - 1] ?? 0) + substitution;
      table[row * columns + column] = Math.min(above, left, diagonal);
    }
  }
  const errors = new Array<number>(Math.max(reference.length, 1)).fill(0);
  let row = reference.length;
  let column = hypothesis.length;
  while (row > 0 || column > 0) {
    const here = table[row * columns + column] ?? 0;
    if (row > 0 && column > 0) {
      let substitution = 1;
      if (reference[row - 1] === hypothesis[column - 1]) {
        substitution = 0;
      }
      if (here === (table[(row - 1) * columns + column - 1] ?? 0) + substitution) {
        errors[row - 1] = (errors[row - 1] ?? 0) + substitution;
        row -= 1;
        column -= 1;
        continue;
      }
    }
    if (row > 0 && here === (table[(row - 1) * columns + column] ?? 0) + 1) {
      errors[row - 1] = (errors[row - 1] ?? 0) + 1;
      row -= 1;
      continue;
    }
    const position = Math.max(row - 1, 0);
    errors[position] = (errors[position] ?? 0) + 1;
    column -= 1;
  }
  return { errors, total: table[reference.length * columns + hypothesis.length] ?? 0 };
}

export function windowRates(errors: number[], referenceLength: number, boundaries: number[]): { start: number; end: number; errors: number; units: number; errorRate: number | null }[] {
  const edges = [...boundaries.filter((boundary) => boundary > 0 && boundary < referenceLength), referenceLength];
  const windows: { start: number; end: number; errors: number; units: number; errorRate: number | null }[] = [];
  let start = 0;
  for (const end of edges) {
    const count = errors.slice(start, end).reduce((sum, value) => sum + value, 0);
    let errorRate: number | null = null;
    if (end > start) {
      errorRate = count / (end - start);
    }
    windows.push({ start, end, errors: count, units: end - start, errorRate });
    start = end;
  }
  return windows;
}
