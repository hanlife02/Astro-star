import type { GetArticleCounterResponse } from "@waline/api";
import { getCollection } from "astro:content";
import { site } from "../config/site";
import { resolveContentDates } from "../utils/content-dates";
import { resolveContentSlug } from "../utils/content-slug";
import { buildSectionTags } from "../utils/content-tags";
import { isPublishedContentEntry } from "../utils/content-visibility";
import { getGitTimestamps } from "../utils/git-timestamps";
import { normalizeWalinePagePath } from "../utils/waline-page-path";
import { getWalineServerURL } from "../utils/waline-server-url";
import {
  collectWalineSiteStats,
  type WalineSiteStatsPaths,
  type WalineSiteStatsSnapshot,
} from "../utils/waline-site-stats";
import { normalizeWalineServerURL } from "../utils/waline-url";

const REQUEST_TIMEOUT_MS = 15_000;
const CONTENT_SECTIONS = ["blog", "note", "project"] as const;

type ContentSection = (typeof CONTENT_SECTIONS)[number];

interface SiteStatsContentEntry {
  id: string;
  filePath?: string;
  data: {
    createdAt?: string | Date;
    routeSlug?: string | number;
    tags?: string[];
    updatedAt?: string | Date;
  };
}

let cachedRuntimePathsPromise: Promise<WalineSiteStatsPaths> | undefined;

export function getSiteFixedPageFiles() {
  return Object.keys(import.meta.glob("/src/pages/**/*.astro"));
}

function resolveEntryPublishDate(
  entry: SiteStatsContentEntry,
  section: ContentSection,
): Date | null {
  const contentPath =
    entry.filePath ?? `src/content/${section}/${entry.id}.mdx`;
  const { createdAt: gitCreatedAt, updatedAt: gitUpdatedAt } =
    getGitTimestamps(contentPath);
  const { createdAt, updatedAt } = resolveContentDates(entry.data, {
    createdAt: gitCreatedAt,
    updatedAt: gitUpdatedAt,
  });
  const pubDate = createdAt ?? updatedAt;
  if (!pubDate || Number.isNaN(pubDate.getTime())) return null;
  return pubDate;
}

export function buildHomeWalineSiteStatsPaths(
  entriesBySection: Record<ContentSection, readonly SiteStatsContentEntry[]>,
  fixedPageFiles: readonly string[] = getSiteFixedPageFiles(),
): WalineSiteStatsPaths {
  const fixedPagePaths = fixedPageFiles
    .map((file) => file.slice("/src/pages".length, -".astro".length))
    .filter((path) => !path.includes("["))
    .map((path) => path.replace(/\/index$/, "/"));

  const contentPagePaths = CONTENT_SECTIONS.flatMap((section) => {
    const entries = entriesBySection[section];
    const datedEntries = entries.filter(
      (entry) => resolveEntryPublishDate(entry, section) !== null,
    );
    const tags = buildSectionTags(
      section,
      datedEntries.map((entry) => ({ id: entry.id, tags: entry.data.tags })),
    );

    return [
      `/${section}/`,
      ...entries.map(
        (entry) =>
          `/${section}/${resolveContentSlug(entry.id, entry.data.routeSlug)}/`,
      ),
      ...tags.map((tag) => tag.href),
    ];
  });

  const viewPaths = Array.from(
    new Set([
      "/",
      ...[...fixedPagePaths, ...contentPagePaths].map(normalizeWalinePagePath),
    ]),
  );

  const articlePaths = CONTENT_SECTIONS.flatMap((section) => {
    const datedArticles: Array<{ href: string; timestamp: number }> = [];

    for (const entry of entriesBySection[section]) {
      const slug = resolveContentSlug(entry.id, entry.data.routeSlug);
      const pubDate = resolveEntryPublishDate(entry, section);

      if (!slug || !pubDate) continue;

      datedArticles.push({
        href: `/${section}/${slug}/`,
        timestamp: pubDate.getTime(),
      });
    }

    return datedArticles
      .sort((a, b) => b.timestamp - a.timestamp)
      .map((article) => normalizeWalinePagePath(article.href));
  });

  return { viewPaths, articlePaths };
}

export async function resolveHomeWalineSiteStatsPaths(): Promise<WalineSiteStatsPaths> {
  cachedRuntimePathsPromise ??= Promise.all([
    getCollection("blog"),
    getCollection("note"),
    getCollection("project"),
  ])
    .then(([blog, note, project]) =>
      buildHomeWalineSiteStatsPaths({
        blog: blog.filter(isPublishedContentEntry),
        note: note.filter(isPublishedContentEntry),
        project: project.filter(isPublishedContentEntry),
      }),
    )
    .catch((error) => {
      cachedRuntimePathsPromise = undefined;
      throw error;
    });

  return cachedRuntimePathsPromise;
}

export async function loadRuntimeHomeSiteStats(): Promise<{
  configured: boolean;
  snapshot?: WalineSiteStatsSnapshot;
}> {
  if (!normalizeWalineServerURL(getWalineServerURL())) {
    return { configured: false };
  }

  const paths = await resolveHomeWalineSiteStatsPaths();
  const snapshot = await loadHomeSiteStatsSnapshot(site.site.url, paths);
  return { configured: true, snapshot };
}

export async function loadHomeSiteStatsSnapshot(
  siteURL: string,
  paths: WalineSiteStatsPaths,
): Promise<WalineSiteStatsSnapshot | undefined> {
  const serverURL = normalizeWalineServerURL(getWalineServerURL());
  if (!serverURL) return;

  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    const origin = new URL(siteURL).origin;
    const endpoint = new URL(serverURL, origin);
    endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/api/article`;
    const stats = await collectWalineSiteStats(paths, async (batch) => {
      const url = new URL(endpoint);
      url.search = new URLSearchParams({
        path: batch.join(","),
        type: "time,reaction0",
        lang: "en",
      }).toString();
      const response = await fetch(url, {
        headers: { Origin: origin },
        signal,
      });
      if (!response.ok) {
        throw new Error(`Waline returned HTTP ${response.status}.`);
      }
      const payload = (await response.json().catch(() => null)) as {
        errno?: number;
        data?: GetArticleCounterResponse;
      } | null;
      if (!payload || payload.errno || !Array.isArray(payload.data)) {
        throw new Error("Waline returned an invalid counter response.");
      }
      return payload.data;
    });
    return { ...stats, savedAt: Date.now() };
  } catch (error) {
    const reason = signal.aborted
      ? `Waline did not respond within ${REQUEST_TIMEOUT_MS / 1000}s.`
      : error instanceof Error
        ? error.message
        : "Unknown error.";
    console.warn(
      "[SiteStats] Could not load the homepage counters during build.",
      reason,
    );
  }
}
