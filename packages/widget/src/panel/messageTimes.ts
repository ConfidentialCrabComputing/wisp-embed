import type { Locale } from "../shared/locale.js";

const dayMs = 24 * 3_600_000;

/** The region of the browser when it speaks the language of the panel, so that dates and hours read as usual there. */
function regionOf(locale: Locale): string {
  if (navigator.language.toLowerCase().startsWith(locale)) {
    return navigator.language;
  }
  return locale;
}

export function writtenTime(at: string | number, locale: Locale, format: Intl.DateTimeFormatOptions): string {
  return new Date(at).toLocaleString(regionOf(locale), format);
}

function dayOf(at: number): number {
  return new Date(at).setHours(0, 0, 0, 0);
}

function dayName(at: number, now: number, locale: Locale): string {
  const days = Math.round((dayOf(at) - dayOf(now)) / dayMs);
  if (days >= -1) {
    return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day");
  }
  return writtenTime(at, locale, { weekday: "long", day: "numeric", month: "long" });
}

/*
 * The days to write between messages, by position: before the first message
 * of each day, and none at all for a Conversation that is only of today. A
 * message without a time was just written.
 */
export function dayMarks(times: (string | undefined)[], now: number, locale: Locale): (string | undefined)[] {
  const days = times.map((time) => Date.parse(time ?? "") || now);
  if (days.every((day) => dayOf(day) === dayOf(now))) {
    return times.map(() => undefined);
  }
  return days.map((day, index) => {
    if (index > 0 && dayOf(days[index - 1] ?? day) === dayOf(day)) {
      return undefined;
    }
    return dayName(day, now, locale);
  });
}
