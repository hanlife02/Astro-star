import { parseFeed } from "@rowanmanning/feed-parser";
import type { FriendLinkItem } from "../config/links";

export interface FriendFeedEntry {
  authorName: string;
  title: string;
  href: string;
  sourceHref: string;
  feedHref: string;
  publishedAt: Date | null;
}

interface FriendFeedOptions {
  concurrency?: number;
  maxSources?: number;
  perFeedLimit?: number;
  requestTimeoutMs?: number;
  totalLimit?: number;
}

const DEFAULT_CONCURRENCY = 4;
const DEFAULT_MAX_SOURCES = 24;
const DEFAULT_PER_FEED_LIMIT = 12;
const DEFAULT_REQUEST_TIMEOUT_MS = 3500;
const DEFAULT_TOTAL_LIMIT = 24;
export const MAX_FEED_REDIRECTS = 3;
export const MAX_FEED_RESPONSE_BYTES = 2 * 1024 * 1024;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const PAGE_ACCEPT_HEADER =
  "text/html,application/xhtml+xml,application/xml;q=0.8,*/*;q=0.5";
const FEED_ACCEPT_HEADER =
  "application/rss+xml,application/atom+xml,application/xml,text/xml;q=0.9,*/*;q=0.5";
const FEED_LINK_TYPE_PATTERN =
  /\b(application\/(?:rss|atom)\+xml|application\/xml|text\/xml)\b/i;
const COMMON_FEED_PATHS = [
  "rss.xml",
  "feed.xml",
  "atom.xml",
  "index.xml",
  "feed",
] as const;

export const FRIEND_FEED_SUCCESS_TTL_MS = 30 * 60 * 1000;
export const FRIEND_FEED_FAILURE_TTL_MS = 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

type Feed = ReturnType<typeof parseFeed>;
type FeedItem = Feed["items"][number];

interface CachedPromiseEntry<T> {
  expiresAt: number;
  promise: Promise<T | null>;
}

const requestCache = new Map<string, CachedPromiseEntry<string>>();
const feedCache = new Map<string, CachedPromiseEntry<Feed>>();

export function clearFriendFeedCache() {
  requestCache.clear();
  feedCache.clear();
}

function getOrCreateCachedPromise<T>(
  cache: Map<string, CachedPromiseEntry<T>>,
  key: string,
  loader: () => Promise<T | null>,
): Promise<T | null> {
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }
  if (cached) {
    cache.delete(key);
  }

  if (cache.size >= MAX_CACHE_ENTRIES) {
    for (const [existingKey, existingEntry] of cache) {
      if (existingEntry.expiresAt <= now) {
        cache.delete(existingKey);
      }
    }
  }
  while (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }

  const entry: CachedPromiseEntry<T> = {
    expiresAt: now + FRIEND_FEED_SUCCESS_TTL_MS,
    promise: Promise.resolve(null),
  };

  entry.promise = loader().then(
    (result) => {
      entry.expiresAt =
        Date.now() +
        (result === null
          ? FRIEND_FEED_FAILURE_TTL_MS
          : FRIEND_FEED_SUCCESS_TTL_MS);
      return result;
    },
    () => {
      entry.expiresAt = Date.now() + FRIEND_FEED_FAILURE_TTL_MS;
      return null;
    },
  );

  cache.set(key, entry);
  return entry.promise;
}

function toPositiveInteger(value: number | undefined, fallback: number) {
  return Number.isFinite(value) && value && value > 0
    ? Math.floor(value)
    : fallback;
}

function normalizeText(value: string | null | undefined) {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function resolveUrl(input: string | null | undefined, base?: string) {
  const value = input?.trim();
  if (!value) return null;

  try {
    const parsed = new URL(value, base);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

function parseIpv4Octets(
  host: string,
): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;

  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }

  return octets as [number, number, number, number];
}

function isPrivateOrReservedIpv4([a, b]: [
  number,
  number,
  number,
  number,
]): boolean {
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;

  return false;
}

function parseIpv6Hextets(rawIpv6: string): number[] | null {
  if (!rawIpv6 || rawIpv6.includes("%")) return null;

  let normalized = rawIpv6.toLowerCase();
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const ipv4Octets = parseIpv4Octets(normalized.slice(lastColon + 1));
    if (!ipv4Octets) return null;
    const high = ((ipv4Octets[0] << 8) | ipv4Octets[1]).toString(16);
    const low = ((ipv4Octets[2] << 8) | ipv4Octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) return null;

  const leftGroups = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
  const rightGroups =
    doubleColonParts.length === 2 && doubleColonParts[1]
      ? doubleColonParts[1].split(":")
      : [];

  if (doubleColonParts.length === 1 && leftGroups.length !== 8) {
    return null;
  }
  if (
    doubleColonParts.length === 2 &&
    leftGroups.length + rightGroups.length >= 8
  ) {
    return null;
  }

  const parseGroup = (group: string) => {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    return Number.parseInt(group, 16);
  };

  const hextets: number[] = [];
  for (const group of leftGroups) {
    const parsed = parseGroup(group);
    if (parsed === null) return null;
    hextets.push(parsed);
  }

  if (doubleColonParts.length === 2) {
    const zeroCount = 8 - (leftGroups.length + rightGroups.length);
    for (let index = 0; index < zeroCount; index += 1) {
      hextets.push(0);
    }
  }

  for (const group of rightGroups) {
    const parsed = parseGroup(group);
    if (parsed === null) return null;
    hextets.push(parsed);
  }

  return hextets.length === 8 ? hextets : null;
}

function isPrivateOrReservedIpv6(hextets: readonly number[]): boolean {
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
  const isZeroPrefix80 =
    h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;

  if (isZeroPrefix80 && h5 === 0) {
    if (h6 === 0 && (h7 === 0 || h7 === 1)) return true;
    return isPrivateOrReservedIpv4([
      (h6 >> 8) & 0xff,
      h6 & 0xff,
      (h7 >> 8) & 0xff,
      h7 & 0xff,
    ]);
  }

  if (isZeroPrefix80 && h5 === 0xffff) {
    return true;
  }

  if (
    h0 === 0x0064 &&
    h1 === 0xff9b &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0
  ) {
    if (
      isPrivateOrReservedIpv4([
        (h6 >> 8) & 0xff,
        h6 & 0xff,
        (h7 >> 8) & 0xff,
        h7 & 0xff,
      ])
    ) {
      return true;
    }
  }

  if ((h0 & 0xfe00) === 0xfc00) return true;
  if ((h0 & 0xffc0) === 0xfe80) return true;
  if ((h0 & 0xffc0) === 0xfec0) return true;
  if ((h0 & 0xff00) === 0xff00) return true;

  return false;
}

export function isSafePublicHttpUrl(urlString: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(urlString.trim());
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost) return false;

  if (rawHost.startsWith("[") || rawHost.endsWith("]")) {
    if (!rawHost.startsWith("[") || !rawHost.endsWith("]")) return false;
    const hextets = parseIpv6Hextets(rawHost.slice(1, -1));
    if (!hextets) return false;
    return !isPrivateOrReservedIpv6(hextets);
  }

  const host = rawHost.replace(/\.+$/, "");
  if (!host) return false;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "local" ||
    host.endsWith(".local")
  ) {
    return false;
  }

  const ipv4Octets = parseIpv4Octets(host);
  if (ipv4Octets) {
    return !isPrivateOrReservedIpv4(ipv4Octets);
  }

  if (!host.includes(".")) {
    return false;
  }

  return true;
}

function decodeAttributeValue(value: string) {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function parseAttributes(tag: string) {
  const attributes = new Map<string, string>();
  const attributePattern =
    /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

  for (const match of tag.matchAll(attributePattern)) {
    const [, rawName, doubleQuoted, singleQuoted, unquoted] = match;
    if (!rawName || rawName.toLowerCase() === "link") continue;

    attributes.set(
      rawName.toLowerCase(),
      decodeAttributeValue(doubleQuoted ?? singleQuoted ?? unquoted ?? ""),
    );
  }

  return attributes;
}

function findAlternateFeedHrefs(html: string, pageHref: string) {
  const hrefs: string[] = [];
  const linkTagPattern = /<link\b[^>]*>/gi;

  for (const match of html.matchAll(linkTagPattern)) {
    const attributes = parseAttributes(match[0]);
    const rel = attributes.get("rel")?.toLowerCase() ?? "";
    const type = attributes.get("type") ?? "";
    const href = attributes.get("href") ?? "";

    if (!rel.split(/\s+/).includes("alternate")) continue;
    if (!FEED_LINK_TYPE_PATTERN.test(type)) continue;

    const resolvedHref = resolveUrl(href, pageHref);
    if (resolvedHref && isSafePublicHttpUrl(resolvedHref)) {
      hrefs.push(resolvedHref);
    }
  }

  return hrefs;
}

function buildCommonFeedHrefs(siteHref: string) {
  const parsedHref = resolveUrl(siteHref);
  if (!parsedHref) return [];

  const url = new URL(parsedHref);
  const hrefs = COMMON_FEED_PATHS.map((path) =>
    new URL(path, new URL("/", url)).toString(),
  );

  if (url.pathname !== "/") {
    const pathBase = url.pathname.endsWith("/")
      ? url
      : new URL(`${url.pathname}/`, url.origin);
    hrefs.push(
      ...COMMON_FEED_PATHS.map((path) => new URL(path, pathBase).toString()),
    );
  }

  return hrefs;
}

function uniqueValues(values: readonly string[]) {
  return Array.from(new Set(values));
}

async function readResponseTextWithinLimit(
  response: Response,
  maxBytes: number,
): Promise<string | null> {
  const contentLengthHeader = response.headers.get("content-length")?.trim();
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (
      !Number.isFinite(contentLength) ||
      contentLength < 0 ||
      contentLength > maxBytes
    ) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
  }

  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    return new TextEncoder().encode(text).byteLength <= maxBytes ? text : null;
  }

  const reader = response.body.getReader();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const rawValue: unknown = value;
      if (rawValue === undefined || rawValue === null) continue;

      let chunk: Uint8Array;
      if (typeof rawValue === "string") {
        chunk = encoder.encode(rawValue);
      } else if (rawValue instanceof Uint8Array) {
        chunk = rawValue;
      } else if (ArrayBuffer.isView(rawValue)) {
        chunk = new Uint8Array(
          rawValue.buffer,
          rawValue.byteOffset,
          rawValue.byteLength,
        );
      } else if (rawValue instanceof ArrayBuffer) {
        chunk = new Uint8Array(rawValue);
      } else {
        chunk = encoder.encode(String(rawValue));
      }

      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }

      text += decoder.decode(chunk, { stream: true });
    }

    text += decoder.decode();
    return text;
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }
}

async function fetchText(
  href: string,
  accept: string,
  requestTimeoutMs: number,
) {
  const initialHref = resolveUrl(href);
  if (!initialHref || !isSafePublicHttpUrl(initialHref)) return null;

  const cacheKey = `${accept} ${initialHref}`;
  return getOrCreateCachedPromise(requestCache, cacheKey, async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);

    try {
      let currentHref = initialHref;
      const visited = new Set<string>([currentHref]);

      for (let redirectCount = 0; ; redirectCount += 1) {
        if (!isSafePublicHttpUrl(currentHref)) return null;

        const response = await fetch(currentHref, {
          headers: {
            accept,
            "user-agent": "Astro-star friend feed fetcher",
          },
          redirect: "manual",
          signal: controller.signal,
        });

        if (REDIRECT_STATUS_CODES.has(response.status)) {
          await response.body?.cancel().catch(() => {});
          if (redirectCount >= MAX_FEED_REDIRECTS) return null;

          const location = response.headers.get("location");
          const nextHref = resolveUrl(location, currentHref);
          if (
            !nextHref ||
            !isSafePublicHttpUrl(nextHref) ||
            visited.has(nextHref)
          ) {
            return null;
          }

          visited.add(nextHref);
          currentHref = nextHref;
          continue;
        }

        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          return null;
        }

        return await readResponseTextWithinLimit(
          response,
          MAX_FEED_RESPONSE_BYTES,
        );
      }
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  });
}

async function discoverFeedHrefs(
  friendLink: FriendLinkItem,
  requestTimeoutMs: number,
) {
  const pageHref = resolveUrl(friendLink.href);
  if (!pageHref || !isSafePublicHttpUrl(pageHref)) return [];

  const html = await fetchText(pageHref, PAGE_ACCEPT_HEADER, requestTimeoutMs);
  const alternateHrefs = html ? findAlternateFeedHrefs(html, pageHref) : [];

  return uniqueValues([...alternateHrefs, ...buildCommonFeedHrefs(pageHref)]);
}

async function fetchFeed(href: string, requestTimeoutMs: number) {
  const normalizedHref = resolveUrl(href);
  if (!normalizedHref || !isSafePublicHttpUrl(normalizedHref)) return null;

  return getOrCreateCachedPromise(feedCache, normalizedHref, async () => {
    const feedText = await fetchText(
      normalizedHref,
      FEED_ACCEPT_HEADER,
      requestTimeoutMs,
    );
    if (!feedText) return null;

    try {
      return parseFeed(feedText);
    } catch {
      const requestEntry = requestCache.get(
        `${FEED_ACCEPT_HEADER} ${normalizedHref}`,
      );
      if (requestEntry) {
        requestEntry.expiresAt = Date.now() + FRIEND_FEED_FAILURE_TTL_MS;
      }
      return null;
    }
  });
}

function toValidDate(date: Date | null | undefined): Date | null {
  if (!date || Number.isNaN(date.getTime())) return null;
  return date;
}

function resolveItemHref(item: FeedItem, feed: Feed, feedHref: string) {
  const baseHref = resolveUrl(feed.url, feedHref) ?? feedHref;
  const rawUrl = item.url?.trim();
  const resolvedHref = rawUrl
    ? resolveUrl(rawUrl, baseHref)
    : resolveUrl(item.id, baseHref);

  return resolvedHref && isSafePublicHttpUrl(resolvedHref)
    ? resolvedHref
    : null;
}

export function toFriendFeedEntry(
  friendLink: FriendLinkItem,
  feed: Feed,
  feedHref: string,
  item: FeedItem,
): FriendFeedEntry | null {
  const title = normalizeText(item.title);
  const href = resolveItemHref(item, feed, feedHref);

  if (!title || !href) return null;

  const authorName =
    friendLink.name ||
    normalizeText(item.authors[0]?.name) ||
    normalizeText(feed.title);

  return {
    authorName,
    title,
    href,
    sourceHref: friendLink.href,
    feedHref,
    publishedAt: toValidDate(item.published) ?? toValidDate(item.updated),
  };
}

async function loadFriendFeedEntries(
  friendLink: FriendLinkItem,
  perFeedLimit: number,
  requestTimeoutMs: number,
) {
  const feedHrefs = await discoverFeedHrefs(friendLink, requestTimeoutMs);

  for (const feedHref of feedHrefs) {
    const feed = await fetchFeed(feedHref, requestTimeoutMs);
    if (!feed) continue;

    const entries = feed.items
      .map((item) => toFriendFeedEntry(friendLink, feed, feedHref, item))
      .filter((entry): entry is FriendFeedEntry => Boolean(entry))
      .sort(compareFriendFeedEntries)
      .slice(0, perFeedLimit);

    if (entries.length > 0) return entries;
  }

  return [];
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
) {
  const results: R[] = [];
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );

  return results;
}

function getEntryTimestamp(date: Date | null) {
  if (!date || Number.isNaN(date.getTime())) return 0;
  return date.getTime();
}

function compareFriendFeedEntries(
  first: FriendFeedEntry,
  second: FriendFeedEntry,
) {
  const firstTime = getEntryTimestamp(first.publishedAt);
  const secondTime = getEntryTimestamp(second.publishedAt);

  if (firstTime !== secondTime) return secondTime - firstTime;

  return `${first.authorName} ${first.title}`.localeCompare(
    `${second.authorName} ${second.title}`,
  );
}

function dedupeEntries(entries: readonly FriendFeedEntry[]) {
  const seen = new Set<string>();
  const deduped: FriendFeedEntry[] = [];

  for (const entry of entries) {
    const key = entry.href || `${entry.authorName} ${entry.title}`;
    if (seen.has(key)) continue;

    seen.add(key);
    deduped.push(entry);
  }

  return deduped;
}

export async function getFriendFeedEntries(
  friendLinks: readonly FriendLinkItem[],
  options: FriendFeedOptions = {},
) {
  const concurrency = toPositiveInteger(
    options.concurrency,
    DEFAULT_CONCURRENCY,
  );
  const maxSources = toPositiveInteger(options.maxSources, DEFAULT_MAX_SOURCES);
  const perFeedLimit = toPositiveInteger(
    options.perFeedLimit,
    DEFAULT_PER_FEED_LIMIT,
  );
  const requestTimeoutMs = toPositiveInteger(
    options.requestTimeoutMs,
    DEFAULT_REQUEST_TIMEOUT_MS,
  );
  const totalLimit = toPositiveInteger(options.totalLimit, DEFAULT_TOTAL_LIMIT);
  const sources = friendLinks
    .filter((friendLink) => {
      const resolvedHref = resolveUrl(friendLink.href);
      return Boolean(resolvedHref && isSafePublicHttpUrl(resolvedHref));
    })
    .slice(0, maxSources);

  const entriesBySource = await mapWithConcurrency(
    sources,
    concurrency,
    (friendLink) =>
      loadFriendFeedEntries(friendLink, perFeedLimit, requestTimeoutMs),
  );

  return dedupeEntries(entriesBySource.flat())
    .sort(compareFriendFeedEntries)
    .slice(0, totalLimit);
}
