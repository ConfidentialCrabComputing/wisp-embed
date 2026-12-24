export interface Unit {
  label: string;
  size: number;
}

export interface Quantity {
  amount: string;
  unit: Unit;
}

export type Units = [Unit, ...Unit[]];

/** Minutes, for how long conversations are kept. */
export const keepingUnits: Units = [
  { label: "minutes", size: 1 },
  { label: "hours", size: 60 },
  { label: "days", size: 1_440 },
];

/** Seconds, for speech. */
export const speechUnits: Units = [
  { label: "seconds", size: 1 },
  { label: "minutes", size: 60 },
  { label: "hours", size: 3_600 },
];

export const sizeUnits: Units = [
  { label: "bytes", size: 1 },
  { label: "KB", size: 1_024 },
  { label: "MB", size: 1_024 ** 2 },
  { label: "GB", size: 1_024 ** 3 },
];

/** Shows a stored whole number in the largest unit that divides it. What is not such a number stays as it is typed. */
export function toQuantity(value: string, units: Units, emptyUnit: Unit): Quantity {
  const stored = Number(value);
  if (value.trim() === "") {
    return { amount: value, unit: emptyUnit };
  }
  if (!Number.isInteger(stored) || stored < 1) {
    return { amount: value, unit: units[0] };
  }
  const unit = units.findLast((entry) => stored % entry.size === 0) ?? units[0];
  return { amount: String(stored / unit.size), unit };
}

export function fromQuantity({ amount, unit }: Quantity): string {
  if (amount.trim() === "" || !Number.isFinite(Number(amount))) {
    return amount;
  }
  return String(Math.round(Number(amount) * unit.size));
}

const count = new Intl.NumberFormat("en");

export function grouped(value: string): string {
  if (!/^\d+$/.test(value)) {
    return value;
  }
  return count.format(Number(value));
}
