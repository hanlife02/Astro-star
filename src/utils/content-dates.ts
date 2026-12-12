import { parseContentLocalDateString } from "./content-time-zone.ts";

interface DateFallbacks {
  createdAt: Date | null;
  updatedAt: Date | null;
}

interface DateFrontmatter {
  createdAt?: string | Date;
  updatedAt?: string | Date;
}

function isValidDate(value: Date | null): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function isUtcMidnight(date: Date) {
  return (
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  );
}

function toValidDate(value?: string | Date | null) {
  if (!value) return null;

  if (value instanceof Date) {
    if (!isValidDate(value)) return null;

    return isUtcMidnight(value)
      ? (parseContentLocalDateString(value.toISOString().slice(0, 10)) ?? value)
      : value;
  }

  return (
    parseContentLocalDateString(value) ??
    (() => {
      const date = new Date(value);
      return isValidDate(date) ? date : null;
    })()
  );
}

export function resolveContentDates(
  frontmatter: DateFrontmatter | undefined,
  fallback: DateFallbacks,
) {
  return {
    createdAt: toValidDate(frontmatter?.createdAt) ?? fallback.createdAt,
    updatedAt: toValidDate(frontmatter?.updatedAt) ?? fallback.updatedAt,
  } satisfies DateFallbacks;
}
