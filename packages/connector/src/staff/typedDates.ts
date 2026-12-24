const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const written = (year: number, month: number, day: number) => [String(year), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");

function exists(date: string): boolean {
  const read = new Date(`${date}T12:00:00Z`);
  return !Number.isNaN(read.getTime()) && read.toISOString().startsWith(date);
}

/*
 * A day as people type it, turned into 2027-01-31: 31/1, 31.01.27 or
 * 31/01/2027, day first. Without a year it is the next one to come. 06/2028,
 * as printed on a box, is the last day of that month. Anything else stays as
 * it was typed, so that the back office can refuse it.
 */
export function dayOf(typed: string, today: string): string {
  const given = typed.trim();
  if (isoDay.test(given)) {
    return given;
  }
  const [, month = "", box = ""] = /^(\d{1,2})[/.-](\d{4})$/.exec(given) ?? [];
  if (box) {
    const last = new Date(Date.UTC(Number(box), Number(month), 0)).getUTCDate();
    const end = written(Number(box), Number(month), last);
    if (exists(end)) {
      return end;
    }
    return typed;
  }
  const [, day = "", inMonth = "", year = ""] = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(given) ?? [];
  if (!day) {
    return typed;
  }
  const thisYear = Number(today.slice(0, 4));
  let found = written(thisYear, Number(inMonth), Number(day));
  if (year) {
    found = written(Number(year.padStart(4, "20")), Number(inMonth), Number(day));
  } else if (found < today) {
    found = written(thisYear + 1, Number(inMonth), Number(day));
  }
  if (!exists(found)) {
    return typed;
  }
  return found;
}

/** A time as people type it, such as 9, 9h30 or 9.30, turned into 09:30. Anything else stays as it was typed. */
export function timeOf(typed: string): string {
  const [, hour = "", minute = "00"] = /^(\d{1,2})(?:\s*[:h.]\s*(\d{2})?)?$/i.exec(typed.trim()) ?? [];
  if (!hour || Number(hour) > 23 || Number(minute) > 59) {
    return typed;
  }
  return `${hour.padStart(2, "0")}:${minute}`;
}
