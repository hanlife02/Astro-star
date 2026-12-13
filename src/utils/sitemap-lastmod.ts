import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { SitemapItem } from "@astrojs/sitemap";
import { parse as parseYaml } from "yaml";
import { resolveContentDates } from "./content-dates";
import { resolveContentSlug } from "./content-slug";
import { getContentTagHref, normalizeContentTags } from "./content-tags";
import { isPublishedFrontmatter } from "./content-visibility";
import { getLoaderEntryId } from "./loader-entry-id";

interface Frontmatter {
  createdAt?: unknown;
  published?: unknown;
  routeSlug?: unknown;
  slug?: unknown;
  tags?: unknown;
  takenAt?: unknown;
  updatedAt?: unknown;
}

export type GitTimestampManifest = Record<
  string,
  { createdAt: string | null; updatedAt: string | null }
>;

export interface SitemapLastmodOptions {
  contentRoot?: string;
  gitTimestamps?: GitTimestampManifest;
}

const CONTENT_COLLECTIONS = ["blog", "note", "project"] as const;
const PROJECT_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CONTENT_ROOT = join(PROJECT_ROOT, "src", "content");
const GIT_TIMESTAMPS_PATH = join(
  PROJECT_ROOT,
  "src",
  "gitlog",
  "git-timestamps.json",
);

interface ContentRouteEntry {
  collection: "blog" | "moment" | "note" | "page" | "project";
  date: Date;
  id: string;
  path: string;
  routeSlug?: number | string;
  tags?: readonly string[];
}

function isContentCollection(
  collection: ContentRouteEntry["collection"],
): collection is (typeof CONTENT_COLLECTIONS)[number] {
  return CONTENT_COLLECTIONS.some((item) => item === collection);
}

function isValidDate(value: Date | null): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function toDate(value: string | null | undefined) {
  if (!value) return null;

  const date = new Date(value);
  return isValidDate(date) ? date : null;
}

function parseFrontmatter(source: string): Frontmatter {
  const match = source.match(/^---\r?\n(?:([\s\S]*?)\r?\n)?---(?:\r?\n|$)/);
  if (!match) return {};

  try {
    const parsed = parseYaml(match[1] ?? "");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Frontmatter)
      : {};
  } catch {
    return {};
  }
}

function readGitTimestamps() {
  if (!existsSync(GIT_TIMESTAMPS_PATH)) return {};

  try {
    return JSON.parse(
      readFileSync(GIT_TIMESTAMPS_PATH, "utf8"),
    ) as GitTimestampManifest;
  } catch {
    return {};
  }
}

function getDateFrontmatterValue(value: unknown) {
  if (value instanceof Date) return value;
  return typeof value === "string" ? value.trim() : undefined;
}

function getSlugFrontmatterValue(value: unknown) {
  return typeof value === "string" || typeof value === "number"
    ? value
    : undefined;
}

function getTagsFrontmatterValue(value: unknown) {
  return Array.isArray(value)
    ? value.filter((tag): tag is string => typeof tag === "string")
    : undefined;
}

function listContentFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];

  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) return listContentFiles(path);
    if (!entry.isFile()) return [];
    if (![".md", ".mdx"].includes(extname(entry.name).toLowerCase())) return [];

    return [path];
  });
}

function getContentId(
  collection: string,
  relativeContentPath: string,
  frontmatterSlug?: unknown,
) {
  const prefix = `${collection}/`;
  const path = relativeContentPath.startsWith(prefix)
    ? relativeContentPath.slice(prefix.length)
    : relativeContentPath;

  // Mirror the glob loader id so map keys match the URLs Astro generates.
  return getLoaderEntryId(path, frontmatterSlug);
}

function setLatest(map: Map<string, Date>, path: string, date: Date) {
  const existing = map.get(path);

  if (!existing || date.getTime() > existing.getTime()) {
    map.set(path, date);
  }
}

function toSitemapUrl(siteUrl: string, path: string) {
  return new URL(path, siteUrl).toString();
}

function getEntries(options?: SitemapLastmodOptions) {
  const contentRoot = options?.contentRoot ?? CONTENT_ROOT;
  const gitTimestamps = options?.gitTimestamps ?? readGitTimestamps();

  return listContentFiles(contentRoot).flatMap((path) => {
    const relativeContentPath = relative(contentRoot, path)
      .split(sep)
      .join("/");
    const contentPath = `src/content/${relativeContentPath}`;
    const [collection] = relativeContentPath.split("/");

    if (!["blog", "moment", "note", "page", "project"].includes(collection))
      return [];

    const source = readFileSync(path, "utf8");
    const frontmatter = parseFrontmatter(source);
    if (
      !isPublishedFrontmatter({
        published:
          typeof frontmatter.published === "boolean"
            ? frontmatter.published
            : undefined,
      })
    ) {
      return [];
    }

    const gitTimestamp = gitTimestamps[contentPath];
    const takenAt =
      collection === "moment"
        ? resolveContentDates(
            { createdAt: getDateFrontmatterValue(frontmatter.takenAt) },
            { createdAt: null, updatedAt: null },
          ).createdAt
        : null;
    const { createdAt, updatedAt } = resolveContentDates(
      {
        createdAt: takenAt ?? getDateFrontmatterValue(frontmatter.createdAt),
        updatedAt: getDateFrontmatterValue(frontmatter.updatedAt),
      },
      {
        createdAt: toDate(gitTimestamp?.createdAt),
        updatedAt: toDate(gitTimestamp?.updatedAt),
      },
    );
    const date = updatedAt ?? createdAt;

    if (!date) return [];

    return [
      {
        collection: collection as ContentRouteEntry["collection"],
        date,
        id: getContentId(
          collection,
          relativeContentPath,
          getSlugFrontmatterValue(frontmatter.slug),
        ),
        path: contentPath,
        routeSlug: getSlugFrontmatterValue(frontmatter.routeSlug),
        tags: getTagsFrontmatterValue(frontmatter.tags),
      } satisfies ContentRouteEntry,
    ];
  });
}

export function createSitemapLastmodSerializer(
  siteUrl: string,
  options?: SitemapLastmodOptions,
) {
  const entries = getEntries(options);
  const lastmodByPath = new Map<string, Date>();

  for (const entry of entries) {
    if (entry.collection === "page") {
      setLatest(lastmodByPath, `/${entry.id}/`, entry.date);
      setLatest(lastmodByPath, "/", entry.date);
      continue;
    }

    if (entry.collection === "moment") {
      setLatest(lastmodByPath, "/moment/", entry.date);
      setLatest(lastmodByPath, "/", entry.date);
      continue;
    }

    if (!isContentCollection(entry.collection)) continue;

    const slug = resolveContentSlug(entry.id, entry.routeSlug);
    setLatest(lastmodByPath, `/${entry.collection}/${slug}/`, entry.date);
    setLatest(lastmodByPath, `/${entry.collection}/`, entry.date);
    setLatest(lastmodByPath, "/", entry.date);

    for (const tag of normalizeContentTags(entry.tags)) {
      if (!tag.slug) continue;
      setLatest(
        lastmodByPath,
        getContentTagHref(entry.collection, tag.slug),
        entry.date,
      );
    }
  }

  const lastmodByUrl = new Map(
    Array.from(lastmodByPath, ([path, date]) => [
      toSitemapUrl(siteUrl, path),
      date.toISOString(),
    ]),
  );

  return (item: SitemapItem) => {
    const lastmod = lastmodByUrl.get(item.url);

    if (lastmod) {
      item.lastmod = lastmod;
    }

    return item;
  };
}
