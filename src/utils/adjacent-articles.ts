import type { CollectionEntry } from "astro:content";
import {
  resolvePublishedSectionEntries,
  type ContentSection,
} from "./content-archive";
import { getGitTimestamps } from "./git-timestamps";

type SectionEntry = CollectionEntry<ContentSection>;

export interface AdjacentArticle {
  href: string;
  title: string;
}

interface DatedArticleEntry extends AdjacentArticle {
  id: string;
  slug: string;
  timestamp: number;
}

const adjacentArticlesCache = new Map<ContentSection, DatedArticleEntry[]>();

function buildDatedEntries(section: ContentSection, entries: SectionEntry[]) {
  return resolvePublishedSectionEntries(section, entries, getGitTimestamps).map(
    ({ href, id, slug, timestamp, title }) => ({
      href,
      id,
      slug,
      timestamp,
      title,
    }),
  );
}

export function getAdjacentArticles(
  section: ContentSection,
  entries: SectionEntry[],
  currentEntryId: string,
) {
  // The memo only pays off across the one-shot production build; in dev it
  // would serve stale titles/orders after content edits, so rebuild there.
  const cachedEntries = import.meta.env.DEV
    ? undefined
    : adjacentArticlesCache.get(section);
  const datedEntries = cachedEntries ?? buildDatedEntries(section, entries);

  if (!cachedEntries) {
    adjacentArticlesCache.set(section, datedEntries);
  }

  const currentArticleIndex = datedEntries.findIndex(
    (entry) => entry.id === currentEntryId,
  );

  return {
    previousArticle:
      currentArticleIndex > 0 ? datedEntries[currentArticleIndex - 1] : null,
    nextArticle:
      currentArticleIndex >= 0 && currentArticleIndex < datedEntries.length - 1
        ? datedEntries[currentArticleIndex + 1]
        : null,
  };
}
