import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { parse as parseYaml } from "yaml";
import { algoliaSiteSearchConfig } from "../src/config/search.ts";
import { site } from "../src/config/site.ts";
import { resolveContentDates } from "../src/utils/content-dates.ts";
import {
  assertUniqueContentSlugs,
  resolveContentSlug,
} from "../src/utils/content-slug.ts";
import { getLoaderEntryId } from "../src/utils/loader-entry-id.ts";
import {
  CONTENT_TIME_ZONE,
  toContentIsoString,
} from "../src/utils/content-time-zone.ts";
import { resolveContentTitle } from "../src/utils/content-title.ts";
import { normalizeContentTags } from "../src/utils/content-tags.ts";
import { isPublishedFrontmatter } from "../src/utils/content-visibility.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONTENT_DIR = join(ROOT, "src", "content");
const GIT_TIMESTAMPS_FILE = join(ROOT, "src", "gitlog", "git-timestamps.json");
const VALID_SECTIONS = ["blog", "note", "project"] as const;
const ALGOLIA_RECORD_SIZE_LIMIT_BYTES = 10000;
const MAX_ALGOLIA_RECORD_BYTES = 9500;
const MAX_RECORD_CONTENT_BYTES = 5200;
const ALGOLIA_BATCH_SIZE = 500;
const ALGOLIA_REQUEST_TIMEOUT_MS = 30_000;

type SectionKey = (typeof VALID_SECTIONS)[number];

interface Frontmatter {
  createdAt?: string;
  description?: string;
  published?: boolean;
  routeSlug?: string | number;
  slug?: string | number;
  title?: string;
  tags?: string[];
  type?: string;
  updatedAt?: string;
}

interface TimestampEntry {
  createdAt: Date | null;
  updatedAt: Date | null;
}

interface AlgoliaRecord {
  objectID: string;
  content: string;
  createdAt?: string;
  description?: string;
  excerpt: string;
  headline: string;
  path: string;
  section: SectionKey;
  sourcePath: string;
  title: string;
  type: string;
  tags: string[];
  updatedAt?: string;
  url: string;
}

interface MdxNode {
  children?: MdxNode[];
  type?: string;
  value?: string;
}

function collectFiles(dir: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath));
    } else if (/\.(md|mdx)$/i.test(entry.name)) {
      files.push(fullPath);
    }
  }

  return files;
}

type RawTimestampManifest = Record<
  string,
  { createdAt: string | null; updatedAt: string | null }
>;

const markdownProcessor = unified().use(remarkParse);
const mdxProcessor = unified().use(remarkParse).use(remarkMdx);

let cachedGitManifestMtimeMs: number | null = null;
let cachedGitManifest: RawTimestampManifest | null = null;

function loadGitTimestampManifest(): RawTimestampManifest | null {
  try {
    if (!existsSync(GIT_TIMESTAMPS_FILE)) {
      cachedGitManifestMtimeMs = null;
      cachedGitManifest = null;
      return null;
    }

    const { mtimeMs } = statSync(GIT_TIMESTAMPS_FILE);
    if (cachedGitManifest && cachedGitManifestMtimeMs === mtimeMs) {
      return cachedGitManifest;
    }

    const parsed = JSON.parse(
      readFileSync(GIT_TIMESTAMPS_FILE, "utf8"),
    ) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      cachedGitManifest = parsed as RawTimestampManifest;
      cachedGitManifestMtimeMs = mtimeMs;
      return cachedGitManifest;
    }
  } catch {
    // Fall back to git/stat when the manifest is missing or malformed.
  }

  return null;
}

function toValidDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function parseFrontmatter(source: string) {
  const normalized = source.replace(/^\uFEFF/, "");
  const match = normalized.match(
    /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/,
  );

  if (!match) {
    return { frontmatter: {}, body: normalized };
  }

  const parsed = parseYaml(match[1] ?? "");
  const frontmatter =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Frontmatter)
      : {};

  return { frontmatter, body: normalized.slice(match[0].length) };
}

function collectText(node: MdxNode, text: string[] = []) {
  if (
    node.type === "text" ||
    node.type === "inlineCode" ||
    node.type === "code"
  ) {
    const value = node.value?.trim();
    if (value) text.push(value);
  }

  for (const child of node.children ?? []) {
    collectText(child, text);
  }

  return text;
}

export function fallbackText(source: string) {
  return source
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^\s*(import|export)\s.+$/gmu, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s*-{3,}\s*$/gm, " ")
    .replace(/^\s*-\s+/gm, " ")
    .replace(/[>#*_~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractText(source: string, filePath?: string) {
  try {
    const processor =
      filePath && /\.mdx$/i.test(filePath) ? mdxProcessor : markdownProcessor;
    const tree = processor.parse(source) as MdxNode;
    return collectText(tree).join(" ").replace(/\s+/g, " ").trim();
  } catch {
    return fallbackText(source);
  }
}

function byteLength(value: string) {
  return Buffer.byteLength(value, "utf8");
}

export function trimToByteLimit(text: string, maxBytes: number) {
  if (maxBytes <= 0) return "";
  if (byteLength(text) <= maxBytes) return text;

  const chars: string[] = [];
  let usedBytes = 0;

  for (const char of text) {
    const charBytes = byteLength(char);
    if (usedBytes + charBytes > maxBytes) break;
    chars.push(char);
    usedBytes += charBytes;
  }

  return chars.join("").trim();
}

export function splitByByteLimit(text: string, maxBytes: number) {
  if (maxBytes <= 0) return [];

  const chunks: string[] = [];
  let chars: string[] = [];
  let currentBytes = 0;

  for (const char of text) {
    const charBytes = byteLength(char);

    if (chars.length > 0 && currentBytes + charBytes > maxBytes) {
      const chunk = chars.join("").trim();
      if (chunk) chunks.push(chunk);
      chars = [char];
      currentBytes = charBytes;
    } else {
      chars.push(char);
      currentBytes += charBytes;
    }
  }

  const tail = chars.join("").trim();
  if (tail) chunks.push(tail);
  return chunks;
}

function chunkText(text: string) {
  const compact = text.replace(/\s+/g, " ").trim();
  if (byteLength(compact) <= MAX_RECORD_CONTENT_BYTES) return [compact];

  const chunks: string[] = [];
  let current = "";

  for (const paragraph of compact.split(/(?<=[.!?。！？])\s+/u)) {
    if (!paragraph) continue;

    const next = current ? `${current} ${paragraph}` : paragraph;

    if (byteLength(next) > MAX_RECORD_CONTENT_BYTES) {
      if (current) chunks.push(current.trim());

      if (byteLength(paragraph) > MAX_RECORD_CONTENT_BYTES) {
        chunks.push(...splitByByteLimit(paragraph, MAX_RECORD_CONTENT_BYTES));
        current = "";
      } else {
        current = paragraph;
      }
    } else {
      current = next;
    }
  }

  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}

function excerpt(text: string) {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > 180 ? `${compact.slice(0, 177)}...` : compact;
}

function recordSize(record: AlgoliaRecord) {
  return byteLength(JSON.stringify(record));
}

function fitRecordSize(record: AlgoliaRecord) {
  let fitted = record;
  let size = recordSize(fitted);

  while (size > MAX_ALGOLIA_RECORD_BYTES && byteLength(fitted.content) > 1000) {
    const overflow = size - MAX_ALGOLIA_RECORD_BYTES;
    const nextContentBytes = Math.max(
      1000,
      byteLength(fitted.content) - overflow - 300,
    );
    const content = trimToByteLimit(fitted.content, nextContentBytes);

    fitted = {
      ...fitted,
      content,
      excerpt: excerpt(content),
    };
    size = recordSize(fitted);
  }

  if (size > ALGOLIA_RECORD_SIZE_LIMIT_BYTES) {
    throw new Error(
      `Generated Algolia record is too large: ${fitted.objectID} size=${size}/${ALGOLIA_RECORD_SIZE_LIMIT_BYTES} bytes.`,
    );
  }

  return fitted;
}

function getLargestRecordSize(records: AlgoliaRecord[]) {
  return records.reduce(
    (largest, record) => {
      const size = recordSize(record);
      return size > largest.size
        ? { objectID: record.objectID, size }
        : largest;
    },
    { objectID: "", size: 0 },
  );
}

export function getGitTimestamps(
  filePath: string,
  manifestOverride?: RawTimestampManifest | null,
): TimestampEntry {
  const relativeKey = relative(ROOT, filePath).replace(/\\/g, "/");
  const manifest =
    manifestOverride === undefined
      ? loadGitTimestampManifest()
      : manifestOverride;
  const manifestEntry = manifest?.[relativeKey];

  if (manifestEntry) {
    const createdAt = toValidDate(manifestEntry.createdAt);
    const updatedAt = toValidDate(manifestEntry.updatedAt);
    if (createdAt || updatedAt) {
      return { createdAt, updatedAt };
    }
  }

  try {
    const gitLog = execFileSync(
      "git",
      [
        "log",
        "--follow",
        "--date=iso-strict-local",
        "--format=%ad",
        "--",
        filePath,
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: { ...process.env, TZ: CONTENT_TIME_ZONE },
      },
    );
    const timestamps = gitLog
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);

    if (timestamps.length > 0) {
      return {
        createdAt: new Date(timestamps[timestamps.length - 1]),
        updatedAt: new Date(timestamps[0]),
      };
    }
  } catch {}

  try {
    const stats = statSync(filePath);
    return {
      createdAt: stats.birthtimeMs > 0 ? stats.birthtime : stats.mtime,
      updatedAt: stats.mtime,
    };
  } catch {
    return { createdAt: null, updatedAt: null };
  }
}

function isSection(value: string): value is SectionKey {
  return VALID_SECTIONS.includes(value as SectionKey);
}

export function buildRecords() {
  const records: AlgoliaRecord[] = [];

  for (const section of VALID_SECTIONS) {
    const sectionDir = join(CONTENT_DIR, section);
    if (!existsSync(sectionDir)) continue;

    const contentEntries = collectFiles(sectionDir).flatMap((filePath) => {
      const source = readFileSync(filePath, "utf8");
      const { frontmatter, body } = parseFrontmatter(source);
      if (!isPublishedFrontmatter(frontmatter)) return [];

      const entryId = getLoaderEntryId(
        relative(sectionDir, filePath).replace(/\\/g, "/"),
        frontmatter.slug,
      );

      return [{ body, entryId, filePath, frontmatter }];
    });

    assertUniqueContentSlugs(
      section,
      contentEntries.map(({ entryId, frontmatter }) => ({
        id: entryId,
        data: { routeSlug: frontmatter.routeSlug },
      })),
    );

    for (const { body, entryId, filePath, frontmatter } of contentEntries) {
      const sourcePath = relative(ROOT, filePath).replace(/\\/g, "/");
      const routeSlug = resolveContentSlug(entryId, frontmatter.routeSlug);
      const title = resolveContentTitle(entryId, frontmatter.title);
      const description = frontmatter.description?.trim();
      const type = frontmatter.type?.trim() || "Uncategorized";
      const path = `/${section}/${routeSlug}/`;
      const url = new URL(path, site.site.url).toString();
      const dates = resolveContentDates(
        frontmatter,
        getGitTimestamps(filePath),
      );
      const text = extractText(body, filePath);
      const tags = normalizeContentTags(frontmatter.tags).map(
        (tag) => tag.label,
      );
      const content = [description, tags.join(" "), text]
        .filter(Boolean)
        .join(" ")
        .trim();
      const chunks = chunkText(content || title);

      chunks.forEach((chunk, index) => {
        records.push(
          fitRecordSize({
            objectID: `${section}/${routeSlug}${chunks.length > 1 ? `#${index + 1}` : ""}`,
            content: chunk,
            createdAt: dates.createdAt
              ? toContentIsoString(dates.createdAt)
              : undefined,
            description,
            excerpt: excerpt(chunk),
            headline: title,
            path,
            section,
            sourcePath,
            title,
            type,
            tags,
            updatedAt: dates.updatedAt
              ? toContentIsoString(dates.updatedAt)
              : undefined,
            url,
          }),
        );
      });
    }
  }

  return records.filter((record) => isSection(record.section));
}

async function algoliaRequest(
  path: string,
  apiKey: string,
  body?: unknown,
  method: "POST" | "DELETE" = "POST",
) {
  const response = await fetch(
    `https://${algoliaSiteSearchConfig.applicationId}.algolia.net${path}`,
    {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Algolia-API-Key": apiKey,
        "X-Algolia-Application-Id": algoliaSiteSearchConfig.applicationId,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(ALGOLIA_REQUEST_TIMEOUT_MS),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Algolia request failed (${response.status}): ${await response.text()}`,
    );
  }

  return response.json() as Promise<unknown>;
}

async function saveRecords(
  apiKey: string,
  records: AlgoliaRecord[],
  indexName: string,
) {
  const indexPath = encodeURIComponent(indexName);

  for (let offset = 0; offset < records.length; offset += ALGOLIA_BATCH_SIZE) {
    const batch = records.slice(offset, offset + ALGOLIA_BATCH_SIZE);

    await algoliaRequest(`/1/indexes/${indexPath}/batch`, apiKey, {
      requests: batch.map((record) => ({
        action: "addObject",
        body: record,
      })),
    });
  }
}

async function replaceAllRecords(apiKey: string, records: AlgoliaRecord[]) {
  const indexName = algoliaSiteSearchConfig.indexName;
  const tmpIndexName = `${indexName}_tmp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const indexPath = encodeURIComponent(indexName);
  const tmpIndexPath = encodeURIComponent(tmpIndexName);

  try {
    try {
      await algoliaRequest(`/1/indexes/${indexPath}/operation`, apiKey, {
        operation: "copy",
        destination: tmpIndexName,
        scope: ["settings", "synonyms", "rules"],
      });
    } catch (error) {
      // First sync: the production index may not exist yet.
      const message = error instanceof Error ? error.message : "";
      if (!message.includes("failed (404)")) throw error;
    }

    await saveRecords(apiKey, records, tmpIndexName);

    // Algolia processes tasks sequentially per index, so the move is queued
    // after every batch above and swaps the index atomically.
    await algoliaRequest(`/1/indexes/${tmpIndexPath}/operation`, apiKey, {
      operation: "move",
      destination: indexName,
    });
  } catch (error) {
    await algoliaRequest(
      `/1/indexes/${tmpIndexPath}`,
      apiKey,
      undefined,
      "DELETE",
    ).catch(() => {});
    throw error;
  }
}

async function main() {
  const indexingKey =
    process.env.ALGOLIA_WRITE_API_KEY || process.env.ALGOLIA_ADMIN_API_KEY;
  const adminKey = process.env.ALGOLIA_ADMIN_API_KEY;
  const dryRun = process.env.ALGOLIA_SYNC_DRY_RUN === "true";

  if (
    !algoliaSiteSearchConfig.applicationId ||
    !algoliaSiteSearchConfig.indexName
  ) {
    console.log(
      "Algolia sync skipped: missing applicationId or indexName in src/config/search.ts.",
    );
    return;
  }

  const records = buildRecords();
  const largestRecord = getLargestRecordSize(records);

  if (dryRun) {
    console.log(
      `Algolia sync dry run: generated ${records.length} records. Largest record: ${largestRecord.objectID} (${largestRecord.size} bytes).`,
    );
    return;
  }

  if (!indexingKey) {
    console.log(
      "Algolia sync skipped: set ALGOLIA_WRITE_API_KEY or ALGOLIA_ADMIN_API_KEY.",
    );
    return;
  }

  if (records.length === 0) {
    throw new Error(
      "Refusing to clear Algolia index because no content records were generated.",
    );
  }

  if (adminKey) {
    await replaceAllRecords(adminKey, records);
  } else {
    console.log(
      "ALGOLIA_ADMIN_API_KEY is not set; stale records from deleted articles will not be removed.",
    );
    await saveRecords(indexingKey, records, algoliaSiteSearchConfig.indexName);
  }

  console.log(
    `Synced ${records.length} Algolia records to ${algoliaSiteSearchConfig.indexName}.`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}
