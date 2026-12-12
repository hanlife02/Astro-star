import { site as siteConfig } from "../config/site";
import { resolveSectionEntry, type TimestampResolver } from "./content-archive";
import { resolveContentDescription } from "./content-description";
import { normalizeContentTags } from "./content-tags";

export interface RssItem {
  categories?: string[];
  description?: string;
  link: string;
  pubDate: Date;
  title: string;
}

const emptyTimestamps: TimestampResolver = () => ({
  createdAt: null,
  updatedAt: null,
});

export function buildRssItems(
  entries: {
    id: string;
    body?: string;
    data: Record<string, any>;
    filePath?: string;
  }[],
  section: string,
  getTimestamps: TimestampResolver = emptyTimestamps,
): RssItem[] {
  const items: RssItem[] = [];

  for (const entry of entries) {
    const resolved = resolveSectionEntry(section, entry, getTimestamps);
    if (!resolved) continue;

    const categories = normalizeContentTags(entry.data.tags).map(
      (tag) => tag.label,
    );
    items.push({
      title: resolved.title,
      description: resolveContentDescription(
        entry.body ?? "",
        entry.data.description,
        siteConfig.site.description,
      ),
      pubDate: resolved.publishedAt,
      link: resolved.href,
      ...(categories.length > 0 ? { categories } : {}),
    });
  }

  return items;
}
