const dateTimeFormat = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

const shortDateTimeFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
});

const countFormat = new Intl.NumberFormat("en-GB");

export function formatDateTime(value: string | Date): string {
  return dateTimeFormat.format(new Date(value));
}

export function formatShortDateTime(value: string): string {
  return shortDateTimeFormat.format(new Date(value));
}

export function formatDate(value: Date): string {
  return dateFormat.format(value);
}

export function formatDay(value: string): string {
  return dayFormat.format(new Date(value));
}

export function formatTime(value: number): string {
  return timeFormat.format(new Date(value));
}

export function formatCount(value: number): string {
  return countFormat.format(value);
}
