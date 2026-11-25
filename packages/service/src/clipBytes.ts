export const maxDepth = 8;

const maxElements = 200_000;

export class Unreadable extends Error {}

export interface Budget {
  elements: number;
}

export function countElement(budget: Budget): void {
  budget.elements += 1;
  if (budget.elements > maxElements) {
    throw new Unreadable("too many elements");
  }
}

export function toSafeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Unreadable("value out of range");
  }
  return Number(value);
}

export function readUint(bytes: Uint8Array, start: number, end: number): number {
  if (end > bytes.length || end - start > 8) {
    throw new Unreadable("bad integer");
  }
  let value = 0n;
  for (let index = start; index < end; index += 1) {
    value = (value << 8n) | BigInt(bytes[index] ?? 0);
  }
  return toSafeNumber(value);
}
