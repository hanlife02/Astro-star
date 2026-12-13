export const ARTICLE_OUTDATED_MONTHS = 3;
export const ARTICLE_OUTDATED_NOTICE_TEXT =
  "本文距上次更新已超过3个月，部分内容可能已过时。";

const CONTENT_TIME_ZONE_OFFSET_MS = 8 * 60 * 60 * 1000;

function toValidTimestamp(
  value: Date | string | null | undefined,
): number | null {
  if (!value) return null;

  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? null : time;
  }

  const trimmed = value.trim();
  if (!trimmed) return null;

  const localMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2})(?::(\d{2})(?::(\d{2}))?)?)?$/,
  );
  if (localMatch) {
    const [, year, month, day, hour = "00", minute = "00", second = "00"] =
      localMatch;
    const parsed = Date.parse(
      `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`,
    );
    if (Number.isNaN(parsed)) return null;

    const shifted = new Date(parsed + CONTENT_TIME_ZONE_OFFSET_MS);
    if (
      shifted.getUTCFullYear() !== Number(year) ||
      shifted.getUTCMonth() + 1 !== Number(month) ||
      shifted.getUTCDate() !== Number(day)
    ) {
      return null;
    }

    return parsed;
  }

  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

export function getArticleOutdatedThreshold(
  lastUpdated: Date | string | null | undefined,
  months = ARTICLE_OUTDATED_MONTHS,
): Date | null {
  const lastUpdatedMs = toValidTimestamp(lastUpdated);
  if (lastUpdatedMs === null || !Number.isFinite(months) || months < 0) {
    return null;
  }

  const shifted = new Date(lastUpdatedMs + CONTENT_TIME_ZONE_OFFSET_MS);
  const totalMonths =
    shifted.getUTCFullYear() * 12 + shifted.getUTCMonth() + Math.trunc(months);
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const maxDayInTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const targetDay = Math.min(shifted.getUTCDate(), maxDayInTargetMonth);

  const thresholdMs =
    Date.UTC(
      targetYear,
      targetMonth,
      targetDay,
      shifted.getUTCHours(),
      shifted.getUTCMinutes(),
      shifted.getUTCSeconds(),
      shifted.getUTCMilliseconds(),
    ) - CONTENT_TIME_ZONE_OFFSET_MS;

  return new Date(thresholdMs);
}

export function isArticleOutdated(
  lastUpdated: Date | string | null | undefined,
  now: Date | string | null | undefined = new Date(),
  months = ARTICLE_OUTDATED_MONTHS,
): boolean {
  const threshold = getArticleOutdatedThreshold(lastUpdated, months);
  const nowMs = toValidTimestamp(now);
  if (!threshold || nowMs === null) return false;

  return nowMs > threshold.getTime();
}
