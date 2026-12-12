import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  clearFriendFeedCache,
  FRIEND_FEED_FAILURE_TTL_MS,
  FRIEND_FEED_SUCCESS_TTL_MS,
  getFriendFeedEntries,
} from "../src/utils/friend-feed.ts";
import {
  createSiteStatsApiHandler,
  SITE_STATS_FAILURE_TTL_MS,
  SITE_STATS_SUCCESS_TTL_MS,
} from "../src/pages/api/site-stats.json.ts";
import { createFriendFeedApiHandler } from "../src/pages/api/friend-feed.json.ts";

const sampleRssFeed = (title: string) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Friend Blog</title>
    <link>https://friend.example/</link>
    <description>Updates from a friend</description>
    <item>
      <title>${title}</title>
      <link>https://friend.example/posts/hello/</link>
      <pubDate>Wed, 15 Apr 2026 08:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;

const sampleFriendPageHtml = `<!doctype html>
<html>
  <head>
    <link rel="alternate" type="application/rss+xml" href="/rss.xml" />
  </head>
  <body>Friend</body>
</html>`;

test("friend-feed cache retries failed fetches after failure TTL and caches valid feeds within success TTL", async (t) => {
  clearFriendFeedCache();
  t.after(() => clearFriendFeedCache());

  let currentTime = 1_000_000;
  t.mock.method(Date, "now", () => currentTime);

  let rssFetchCalls = 0;
  let shouldFailRss = true;
  let feedItemTitle = "First Post";

  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://friend.example/") {
      return new Response(sampleFriendPageHtml, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    if (url === "https://friend.example/rss.xml") {
      rssFetchCalls += 1;
      if (shouldFailRss) {
        return new Response("Upstream unavailable", { status: 503 });
      }
      return new Response(sampleRssFeed(feedItemTitle), {
        status: 200,
        headers: { "content-type": "application/rss+xml; charset=utf-8" },
      });
    }

    return new Response("Not found", { status: 404 });
  });

  const friendLinks = [
    {
      name: "Alice",
      description: "Alice blog",
      href: "https://friend.example/",
      avatarSrc: "https://friend.example/avatar.webp",
    },
  ];

  // 1. Initial transient failure returns empty and negative-caches within FAILURE_TTL_MS.
  const firstAttempt = await getFriendFeedEntries(friendLinks);
  assert.equal(firstAttempt.length, 0);
  assert.equal(rssFetchCalls, 1);

  shouldFailRss = false;
  currentTime += FRIEND_FEED_FAILURE_TTL_MS - 1_000;
  const cachedFailureAttempt = await getFriendFeedEntries(friendLinks);
  assert.equal(cachedFailureAttempt.length, 0);
  assert.equal(rssFetchCalls, 1);

  // 2. After FAILURE_TTL_MS expires, getFriendFeedEntries retries and caches the valid feed.
  currentTime += 2_000;
  const recoveredEntries = await getFriendFeedEntries(friendLinks);
  assert.equal(recoveredEntries.length, 1);
  assert.equal(recoveredEntries[0]?.authorName, "Alice");
  assert.equal(recoveredEntries[0]?.title, "First Post");
  assert.equal(rssFetchCalls, 2);

  // 3. Within SUCCESS_TTL_MS, valid feed stays cached without re-fetching.
  feedItemTitle = "Updated Post";
  currentTime += FRIEND_FEED_SUCCESS_TTL_MS - 1_000;
  const cachedSuccessEntries = await getFriendFeedEntries(friendLinks);
  assert.equal(cachedSuccessEntries[0]?.title, "First Post");
  assert.equal(rssFetchCalls, 2);

  // 4. After SUCCESS_TTL_MS expires, fresh feed items are fetched.
  currentTime += 2_000;
  const refreshedEntries = await getFriendFeedEntries(friendLinks);
  assert.equal(refreshedEntries[0]?.title, "Updated Post");
  assert.equal(rssFetchCalls, 3);
});

test("/api/site-stats.json deduplicates concurrent requests and caches success and failure states", async () => {
  let currentTime = 5_000_000;
  let loadCalls = 0;
  let pendingStats = Promise.withResolvers<{
    configured: boolean;
    snapshot?: {
      views: number;
      likes: number;
      homeViews: number;
      savedAt: number;
    };
  }>();

  const api = createSiteStatsApiHandler(
    () => {
      loadCalls += 1;
      return pendingStats.promise;
    },
    { now: () => currentTime },
  );

  // Fire 3 concurrent requests while cold -> single-flight calls loader once.
  const concurrentRequests = [
    api.GET({} as Parameters<typeof api.GET>[0]),
    api.GET({} as Parameters<typeof api.GET>[0]),
    api.GET({} as Parameters<typeof api.GET>[0]),
  ];
  assert.equal(loadCalls, 1);

  pendingStats.resolve({
    configured: true,
    snapshot: {
      views: 1280,
      likes: 64,
      homeViews: 320,
      savedAt: currentTime,
    },
  });

  const responses = await Promise.all(concurrentRequests);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("cache-control"),
      "public, max-age=120, s-maxage=300",
    );
    assert.deepEqual(await response.json(), {
      views: 1280,
      likes: 64,
      homeViews: 320,
      savedAt: 5_000_000,
    });
  }
  assert.equal(loadCalls, 1);

  // Within 5-minute TTL -> served directly from cache.
  currentTime += SITE_STATS_SUCCESS_TTL_MS - 1_000;
  const cachedResponse = await api.GET({} as Parameters<typeof api.GET>[0]);
  assert.equal(cachedResponse.status, 200);
  assert.equal(loadCalls, 1);

  // After TTL expiry -> unconfigured response uses no-store and 30s TTL.
  currentTime += 2_000;
  pendingStats = Promise.withResolvers();
  pendingStats.resolve({ configured: false });
  const unconfiguredResponse = await api.GET(
    {} as Parameters<typeof api.GET>[0],
  );
  assert.equal(unconfiguredResponse.status, 200);
  assert.equal(unconfiguredResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await unconfiguredResponse.json(), { configured: false });
  assert.equal(loadCalls, 2);

  // After 30s failure TTL -> configured-but-unavailable returns 204 no-store.
  currentTime += SITE_STATS_FAILURE_TTL_MS + 1_000;
  pendingStats = Promise.withResolvers();
  pendingStats.resolve({ configured: true, snapshot: undefined });
  const unavailableResponse = await api.GET(
    {} as Parameters<typeof api.GET>[0],
  );
  assert.equal(unavailableResponse.status, 204);
  assert.equal(unavailableResponse.headers.get("cache-control"), "no-store");
  assert.equal(loadCalls, 3);
});

test("/api/friend-feed.json serializes entries with cache headers and single-flight caching", async () => {
  let currentTime = 9_000_000;
  let loadCalls = 0;

  const api = createFriendFeedApiHandler(
    async () => {
      loadCalls += 1;
      return [
        {
          authorName: "Bob",
          title: "Astro Performance",
          href: "https://bob.example/astro/",
          sourceHref: "https://bob.example/",
          feedHref: "https://bob.example/rss.xml",
          publishedAt: new Date("2026-04-16T12:30:00.000Z"),
        },
      ];
    },
    { now: () => currentTime },
  );

  const [first, second] = await Promise.all([
    api.GET({} as Parameters<typeof api.GET>[0]),
    api.GET({} as Parameters<typeof api.GET>[0]),
  ]);
  assert.equal(loadCalls, 1);
  assert.equal(first.status, 200);
  assert.equal(
    first.headers.get("cache-control"),
    "public, max-age=300, s-maxage=1800",
  );
  assert.deepEqual(await first.json(), {
    entries: [
      {
        authorName: "Bob",
        title: "Astro Performance",
        href: "https://bob.example/astro/",
        publishedAtIso: "2026-04-16T12:30:00.000Z",
        publishedLabel: "2026-04-16",
      },
    ],
  });
  assert.equal((await second.json()).entries.length, 1);
});

test("static endpoints rss.xml and robots.txt are prerendered into dist/client", () => {
  const buildRoot = join(process.cwd(), "dist", "client");
  const rssPath = join(buildRoot, "rss.xml");
  const robotsPath = join(buildRoot, "robots.txt");

  assert.equal(
    existsSync(rssPath),
    true,
    "expected dist/client/rss.xml to be emitted at build time",
  );
  assert.equal(
    existsSync(robotsPath),
    true,
    "expected dist/client/robots.txt to be emitted at build time",
  );

  const rssXml = readFileSync(rssPath, "utf8");
  assert.match(rssXml, /<rss\b/);
  assert.match(rssXml, /<channel>/);

  const robotsTxt = readFileSync(robotsPath, "utf8");
  assert.match(robotsTxt, /User-agent:\s*\*/);
  assert.match(robotsTxt, /Sitemap:\s*https?:\/\/[^\s]+sitemap-index\.xml/);
});
