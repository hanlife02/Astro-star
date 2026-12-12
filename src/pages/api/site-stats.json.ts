import type { APIRoute } from "astro";
import type { WalineSiteStatsSnapshot } from "../../utils/waline-site-stats";

export const SITE_STATS_SUCCESS_TTL_MS = 5 * 60 * 1000;
export const SITE_STATS_FAILURE_TTL_MS = 30 * 1000;

export type SiteStatsLoaderResult =
  | { configured: boolean; snapshot?: WalineSiteStatsSnapshot }
  | WalineSiteStatsSnapshot
  | null
  | undefined;

type CachedSiteStatsEntry =
  | {
      kind: "ok";
      expiresAt: number;
      snapshot: WalineSiteStatsSnapshot;
    }
  | {
      kind: "unconfigured" | "unavailable";
      expiresAt: number;
    };

export interface SiteStatsApiOptions {
  now?: () => number;
  successTtlMs?: number;
  failureTtlMs?: number;
}

function isValidSnapshot(value: unknown): value is WalineSiteStatsSnapshot {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<WalineSiteStatsSnapshot>;
  return (
    typeof candidate.views === "number" &&
    Number.isFinite(candidate.views) &&
    typeof candidate.likes === "number" &&
    Number.isFinite(candidate.likes) &&
    typeof candidate.homeViews === "number" &&
    Number.isFinite(candidate.homeViews) &&
    typeof candidate.savedAt === "number" &&
    Number.isFinite(candidate.savedAt)
  );
}

function toResponse(entry: CachedSiteStatsEntry): Response {
  if (entry.kind === "ok") {
    return new Response(
      JSON.stringify({
        views: entry.snapshot.views,
        likes: entry.snapshot.likes,
        homeViews: entry.snapshot.homeViews,
        savedAt: entry.snapshot.savedAt,
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=120, s-maxage=300",
        },
      },
    );
  }

  if (entry.kind === "unconfigured") {
    return new Response(JSON.stringify({ configured: false }), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  return new Response(null, {
    status: 204,
    headers: {
      "cache-control": "no-store",
    },
  });
}

export function createSiteStatsApiHandler(
  loadStats: () => Promise<SiteStatsLoaderResult>,
  options: SiteStatsApiOptions = {},
) {
  const now = options.now ?? Date.now;
  const successTtlMs = options.successTtlMs ?? SITE_STATS_SUCCESS_TTL_MS;
  const failureTtlMs = options.failureTtlMs ?? SITE_STATS_FAILURE_TTL_MS;
  let cachedEntry: CachedSiteStatsEntry | undefined;
  let inFlightPromise: Promise<CachedSiteStatsEntry> | undefined;

  const reset = () => {
    cachedEntry = undefined;
    inFlightPromise = undefined;
  };

  const handler: APIRoute = async () => {
    const currentTime = now();
    if (cachedEntry && cachedEntry.expiresAt > currentTime) {
      return toResponse(cachedEntry);
    }

    if (!inFlightPromise) {
      inFlightPromise = (async (): Promise<CachedSiteStatsEntry> => {
        try {
          const result = await loadStats();
          const settledAt = now();

          if (isValidSnapshot(result)) {
            const entry: CachedSiteStatsEntry = {
              kind: "ok",
              expiresAt: settledAt + successTtlMs,
              snapshot: result,
            };
            cachedEntry = entry;
            return entry;
          }

          if (result && typeof result === "object" && "configured" in result) {
            if (!result.configured) {
              const entry: CachedSiteStatsEntry = {
                kind: "unconfigured",
                expiresAt: settledAt + failureTtlMs,
              };
              cachedEntry = entry;
              return entry;
            }

            if (isValidSnapshot(result.snapshot)) {
              const entry: CachedSiteStatsEntry = {
                kind: "ok",
                expiresAt: settledAt + successTtlMs,
                snapshot: result.snapshot,
              };
              cachedEntry = entry;
              return entry;
            }

            const entry: CachedSiteStatsEntry = {
              kind: "unavailable",
              expiresAt: settledAt + failureTtlMs,
            };
            cachedEntry = entry;
            return entry;
          }

          const entry: CachedSiteStatsEntry = {
            kind: "unconfigured",
            expiresAt: settledAt + failureTtlMs,
          };
          cachedEntry = entry;
          return entry;
        } catch {
          const entry: CachedSiteStatsEntry = {
            kind: "unavailable",
            expiresAt: now() + failureTtlMs,
          };
          cachedEntry = entry;
          return entry;
        } finally {
          inFlightPromise = undefined;
        }
      })();
    }

    return toResponse(await inFlightPromise);
  };

  return { GET: handler, reset };
}

const defaultRuntime = createSiteStatsApiHandler(async () => {
  const { loadRuntimeHomeSiteStats } =
    await import("../../server/home-site-stats");
  return loadRuntimeHomeSiteStats();
});

export const GET: APIRoute = defaultRuntime.GET;
export const resetSiteStatsApiCache = defaultRuntime.reset;
