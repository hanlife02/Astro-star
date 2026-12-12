import type { APIRoute } from "astro";
import { friendLinks } from "../../config/links";
import {
  FRIEND_FEED_FAILURE_TTL_MS,
  FRIEND_FEED_SUCCESS_TTL_MS,
  getFriendFeedEntries,
  type FriendFeedEntry,
} from "../../utils/friend-feed";

export interface SerializedFriendFeedEntry {
  authorName: string;
  title: string;
  href: string;
  publishedAtIso: string | null;
  publishedLabel: string | null;
}

export interface FriendFeedApiPayload {
  entries: SerializedFriendFeedEntry[];
}

interface CachedFriendFeedPayload {
  expiresAt: number;
  payload: FriendFeedApiPayload;
}

export interface FriendFeedApiOptions {
  now?: () => number;
  successTtlMs?: number;
  failureTtlMs?: number;
  hasConfiguredSources?: () => boolean;
}

function serializeFriendFeedEntry(
  entry: FriendFeedEntry,
): SerializedFriendFeedEntry {
  const validDate =
    entry.publishedAt && !Number.isNaN(entry.publishedAt.getTime())
      ? entry.publishedAt
      : null;
  const iso = validDate ? validDate.toISOString() : null;

  return {
    authorName: entry.authorName,
    title: entry.title,
    href: entry.href,
    publishedAtIso: iso,
    publishedLabel: iso ? iso.slice(0, 10) : null,
  };
}

function toJsonResponse(payload: FriendFeedApiPayload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300, s-maxage=1800",
    },
  });
}

export function createFriendFeedApiHandler(
  loadEntries: () => Promise<readonly FriendFeedEntry[]>,
  options: FriendFeedApiOptions = {},
) {
  const now = options.now ?? Date.now;
  const successTtlMs = options.successTtlMs ?? FRIEND_FEED_SUCCESS_TTL_MS;
  const failureTtlMs = options.failureTtlMs ?? FRIEND_FEED_FAILURE_TTL_MS;
  const hasConfiguredSources =
    options.hasConfiguredSources ?? (() => friendLinks.length > 0);

  let cached: CachedFriendFeedPayload | undefined;
  let inFlightPromise: Promise<FriendFeedApiPayload> | undefined;

  const reset = () => {
    cached = undefined;
    inFlightPromise = undefined;
  };

  const handler: APIRoute = async () => {
    const currentTime = now();
    if (cached && cached.expiresAt > currentTime) {
      return toJsonResponse(cached.payload);
    }

    if (!inFlightPromise) {
      inFlightPromise = (async (): Promise<FriendFeedApiPayload> => {
        try {
          const entries = await loadEntries();
          const payload: FriendFeedApiPayload = {
            entries: entries.map(serializeFriendFeedEntry),
          };
          const ttlMs =
            payload.entries.length === 0 && hasConfiguredSources()
              ? failureTtlMs
              : successTtlMs;

          cached = {
            expiresAt: now() + ttlMs,
            payload,
          };
          return payload;
        } catch {
          const fallbackPayload: FriendFeedApiPayload = { entries: [] };
          cached = {
            expiresAt: now() + failureTtlMs,
            payload: fallbackPayload,
          };
          return fallbackPayload;
        } finally {
          inFlightPromise = undefined;
        }
      })();
    }

    return toJsonResponse(await inFlightPromise);
  };

  return { GET: handler, reset };
}

const defaultRuntime = createFriendFeedApiHandler(() =>
  getFriendFeedEntries(friendLinks, {
    perFeedLimit: 24,
    totalLimit: 48,
  }),
);

export const GET: APIRoute = defaultRuntime.GET;
export const resetFriendFeedApiCache = defaultRuntime.reset;
