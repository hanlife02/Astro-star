import { resolveContentDates } from "./content-dates";
import { resolveContentSlug } from "./content-slug";
import {
  formatContentDate,
  getContentYear,
  toContentIsoString,
} from "./content-time-zone";
import { resolveContentTitle } from "./content-title";
import { isPublishedContentEntry } from "./content-visibility";

export const CONTENT_SECTIONS = ["blog", "note", "project"] as const;
export type ContentSection = (typeof CONTENT_SECTIONS)[number];

export interface TimestampFallback {
  createdAt: Date | null;
  updatedAt: Date | null;
}

export type TimestampResolver = (contentPath: string) => TimestampFallback;

const emptyTimestamps: TimestampResolver = () => ({
  createdAt: null,
  updatedAt: null,
});

export interface SectionEntryLike {
  id: string;
  body?: string;
  filePath?: string;
  data: {
    createdAt?: string | Date;
    published?: boolean;
    routeSlug?: unknown;
    tags?: string[];
    title?: string;
    updatedAt?: string | Date;
  };
}

export interface ResolvedSectionEntry<
  TEntry extends SectionEntryLike = SectionEntryLike,
> {
  entry: TEntry;
  id: string;
  section: string;
  title: string;
  slug: string;
  href: string;
  contentPath: string;
  createdAt: Date | null;
  updatedAt: Date | null;
  publishedAt: Date;
  timestamp: number;
  year: string;
}

export interface ArchiveArticleItem {
  createdAt: Date;
  createdAtIso: string;
  createdLabel: string;
  href: string;
  title: string;
  year: string;
}

export interface YearTimelineGroup<TItem extends { year: string }> {
  year: string;
  articles: TItem[];
}

export function resolveSectionEntry<TEntry extends SectionEntryLike>(
  section: string,
  entry: TEntry,
  getTimestamps: TimestampResolver = emptyTimestamps,
): ResolvedSectionEntry<TEntry> | null {
  const title = resolveContentTitle(entry.id, entry.data.title);
  const slug = resolveContentSlug(entry.id, entry.data.routeSlug);
  const contentPath =
    entry.filePath ?? `src/content/${section}/${entry.id}.mdx`;
  const { createdAt: fallbackCreatedAt, updatedAt: fallbackUpdatedAt } =
    getTimestamps(contentPath);
  const { createdAt, updatedAt } = resolveContentDates(entry.data, {
    createdAt: fallbackCreatedAt,
    updatedAt: fallbackUpdatedAt,
  });
  const publishedAt = createdAt ?? updatedAt;

  if (!slug || !publishedAt || Number.isNaN(publishedAt.getTime())) {
    return null;
  }

  return {
    entry,
    id: entry.id,
    section,
    title,
    slug,
    href: `/${section}/${slug}/`,
    contentPath,
    createdAt,
    updatedAt,
    publishedAt,
    timestamp: publishedAt.getTime(),
    year: getContentYear(publishedAt),
  };
}

export function compareSectionEntries(
  a: Pick<ResolvedSectionEntry, "href" | "timestamp" | "title">,
  b: Pick<ResolvedSectionEntry, "href" | "timestamp" | "title">,
): number {
  return (
    b.timestamp - a.timestamp ||
    a.title.localeCompare(b.title, "en-US") ||
    a.href.localeCompare(b.href, "en-US")
  );
}

export function resolvePublishedSectionEntries<TEntry extends SectionEntryLike>(
  section: string,
  entries: readonly TEntry[],
  getTimestamps: TimestampResolver = emptyTimestamps,
): ResolvedSectionEntry<TEntry>[] {
  return entries
    .filter(isPublishedContentEntry)
    .map((entry) => resolveSectionEntry(section, entry, getTimestamps))
    .filter(
      (resolved): resolved is ResolvedSectionEntry<TEntry> => resolved !== null,
    )
    .sort(compareSectionEntries);
}

export function toArchiveArticleItem(
  resolved: Pick<
    ResolvedSectionEntry,
    "href" | "publishedAt" | "title" | "year"
  >,
): ArchiveArticleItem {
  return {
    createdAt: resolved.publishedAt,
    createdAtIso: toContentIsoString(resolved.publishedAt),
    createdLabel: formatContentDate(resolved.publishedAt),
    href: resolved.href,
    title: resolved.title,
    year: resolved.year,
  };
}

export function groupItemsByYear<TItem extends { year: string }>(
  items: readonly TItem[],
): YearTimelineGroup<TItem>[] {
  const groups: YearTimelineGroup<TItem>[] = [];

  for (const item of items) {
    const currentGroup = groups[groups.length - 1];

    if (currentGroup?.year === item.year) {
      currentGroup.articles.push(item);
    } else {
      groups.push({ year: item.year, articles: [item] });
    }
  }

  return groups;
}
