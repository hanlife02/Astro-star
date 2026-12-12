import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { parseFeed } from "@rowanmanning/feed-parser";
import {
  clearFriendFeedCache,
  getFriendFeedEntries,
  isSafePublicHttpUrl,
  MAX_FEED_RESPONSE_BYTES,
  resolveUrl,
  toFriendFeedEntry,
} from "../src/utils/friend-feed";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "astro:content") {
      return nextResolve("astro/content/config", context);
    }
    return nextResolve(specifier, context);
  },
});

const { projectSchema } = await import("../src/content.config");

function resetFeedTestState(t: TestContext) {
  clearFriendFeedCache();
  t.after(() => clearFriendFeedCache());
}

test("resolveUrl only accepts http and https URLs", () => {
  const base = "https://friend.example/feed.xml";

  for (const unsafe of [
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "  java\n\tscript:alert(1)  ",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "blob:https://friend.example/550e8400-e29b-41d4-a716-446655440000",
    "mailto:user@example.com",
    "ftp://friend.example/archive.zip",
  ]) {
    assert.equal(resolveUrl(unsafe, base), null, unsafe);
    assert.equal(resolveUrl(unsafe), null, unsafe);
  }

  assert.equal(
    resolveUrl("/posts/hello", base),
    "https://friend.example/posts/hello",
  );
  assert.equal(
    resolveUrl("http://friend.example/rss.xml"),
    "http://friend.example/rss.xml",
  );
});

test("RSS and Atom items with javascript: or data: links are rejected even when guid/id is present", async (t) => {
  resetFeedTestState(t);

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Friend Blog</title>
    <link>https://xss.friend.example/</link>
    <description>Updates</description>
    <item>
      <title>XSS Link Only</title>
      <link>javascript:alert(1)</link>
    </item>
    <item>
      <title>XSS Link With Slug Guid</title>
      <link>javascript:alert(2)</link>
      <guid>post-slug</guid>
    </item>
    <item>
      <title>Data URI Link</title>
      <link>data:text/html,&lt;script&gt;alert(3)&lt;/script&gt;</link>
      <guid>https://xss.friend.example/should-not-fallback</guid>
    </item>
    <item>
      <title>Loopback Item Link</title>
      <link>http://127.0.0.1:8080/internal</link>
    </item>
    <item>
      <title>Valid Relative Post</title>
      <link>/posts/safe-entry</link>
      <pubDate>Wed, 01 Apr 2026 10:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;

  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://xss.friend.example/") {
      return new Response(
        `<link rel="alternate" type="application/rss+xml" href="/rss.xml">`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    if (url === "https://xss.friend.example/rss.xml") {
      return new Response(rssXml, {
        status: 200,
        headers: { "content-type": "application/rss+xml" },
      });
    }
    return new Response("Not Found", { status: 404 });
  });

  const entries = await getFriendFeedEntries([
    {
      name: "Friend",
      description: "Test",
      href: "https://xss.friend.example",
      avatarSrc: "",
    },
  ]);

  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.title, "Valid Relative Post");
  assert.equal(entries[0]?.href, "https://xss.friend.example/posts/safe-entry");
});

test("isSafePublicHttpUrl rejects loopback, link-local, private, and IPv4-mapped IPv6 targets", () => {
  for (const blocked of [
    "http://localhost/feed.xml",
    "http://localhost.:3000/feed.xml",
    "http://api.localhost/feed.xml",
    "http://nas.local/feed.xml",
    "http://intranet/feed.xml",
    "http://127.0.0.1/feed.xml",
    "http://127.255.255.254:8080/feed.xml",
    "http://127.1/feed.xml",
    "http://2130706433/feed.xml",
    "http://0.0.0.0/feed.xml",
    "http://10.0.0.1/feed.xml",
    "http://100.64.0.1/feed.xml",
    "http://100.127.255.254/feed.xml",
    "http://169.254.169.254/latest/meta-data/",
    "http://172.16.0.1/feed.xml",
    "http://172.31.255.254/feed.xml",
    "http://192.168.1.1/feed.xml",
    "http://[::1]/feed.xml",
    "http://[::]/feed.xml",
    "http://[::ffff:127.0.0.1]/feed.xml",
    "http://[::ffff:169.254.169.254]/feed.xml",
    "http://[fc00::1]/feed.xml",
    "http://[fd12:3456:789a::1]/feed.xml",
    "http://[fe80::1]/feed.xml",
    "javascript:alert(1)",
    "file:///etc/passwd",
  ]) {
    assert.equal(isSafePublicHttpUrl(blocked), false, blocked);
  }

  for (const allowed of [
    "https://friend.example/feed.xml",
    "http://blog.friend.example/rss.xml",
    "http://93.184.216.34/feed.xml",
    "https://[2606:4700:4700::1111]/feed.xml",
  ]) {
    assert.equal(isSafePublicHttpUrl(allowed), true, allowed);
  }
});

test("private URLs, unsafe alternate links, and redirects to loopback are blocked without fetching private targets", async (t) => {
  resetFeedTestState(t);

  const requestedUrls: string[] = [];

  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requestedUrls.push(url);
      assert.equal(init?.redirect, "manual");

      if (url === "https://ssrf.friend.example/") {
        return new Response(
          [
            `<link rel="alternate" type="application/rss+xml" href="http://127.0.0.1:9000/internal.xml">`,
            `<link rel="alternate" type="application/rss+xml" href="https://ssrf.friend.example/redirect-private.xml">`,
            `<link rel="alternate" type="application/rss+xml" href="https://ssrf.friend.example/redirect-public.xml">`,
          ].join(""),
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }

      if (url === "https://ssrf.friend.example/redirect-private.xml") {
        return new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/secret-feed.xml" },
        });
      }

      if (url === "https://ssrf.friend.example/redirect-public.xml") {
        return new Response(null, {
          status: 301,
          headers: { location: "https://cdn.friend.example/feed.xml" },
        });
      }

      if (url === "https://cdn.friend.example/feed.xml") {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>CDN Feed</title>
    <link>https://ssrf.friend.example/</link>
    <description>Safe redirect</description>
    <item>
      <title>Public Post</title>
      <link>https://ssrf.friend.example/posts/public</link>
    </item>
  </channel>
</rss>`,
          { status: 200, headers: { "content-type": "application/rss+xml" } },
        );
      }

      return new Response("Not Found", { status: 404 });
    },
  );

  const entries = await getFriendFeedEntries([
    {
      name: "Loopback Source",
      description: "",
      href: "http://127.0.0.1:8080",
      avatarSrc: "",
    },
    {
      name: "Metadata Source",
      description: "",
      href: "http://169.254.169.254/latest/meta-data/",
      avatarSrc: "",
    },
    {
      name: "Localhost Source",
      description: "",
      href: "http://localhost:4321",
      avatarSrc: "",
    },
    {
      name: "Public Source",
      description: "",
      href: "https://ssrf.friend.example",
      avatarSrc: "",
    },
  ]);

  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.href, "https://ssrf.friend.example/posts/public");
  assert.ok(
    requestedUrls.every(
      (url) =>
        !url.includes("127.0.0.1") &&
        !url.includes("169.254.169.254") &&
        !url.includes("localhost"),
    ),
    `Unexpected private fetch in: ${requestedUrls.join(", ")}`,
  );
});

test("responses larger than 2 MB abort cleanly and return empty entries", async (t) => {
  resetFeedTestState(t);

  let streamCancelled = false;
  let producedBytes = 0;
  const chunkSize = 256 * 1024;
  const chunk = new Uint8Array(chunkSize).fill(65);

  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = String(input);

    if (url === "https://oversized.friend.example/") {
      return new Response(
        [
          `<link rel="alternate" type="application/rss+xml" href="/header-oversized.xml">`,
          `<link rel="alternate" type="application/rss+xml" href="/stream-oversized.xml">`,
        ].join(""),
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }

    if (url === "https://oversized.friend.example/header-oversized.xml") {
      return new Response("too large by header", {
        status: 200,
        headers: {
          "content-type": "application/rss+xml",
          "content-length": String(MAX_FEED_RESPONSE_BYTES + 1024),
        },
      });
    }

    if (url === "https://oversized.friend.example/stream-oversized.xml") {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          producedBytes += chunk.byteLength;
          controller.enqueue(chunk);
          if (producedBytes >= MAX_FEED_RESPONSE_BYTES * 4) {
            controller.close();
          }
        },
        cancel() {
          streamCancelled = true;
        },
      });

      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/rss+xml" },
      });
    }

    return new Response("Not Found", { status: 404 });
  });

  const entries = await getFriendFeedEntries([
    {
      name: "Oversized Feed",
      description: "",
      href: "https://oversized.friend.example",
      avatarSrc: "",
    },
  ]);

  assert.deepEqual(entries, []);
  assert.equal(streamCancelled, true);
  assert.ok(
    producedBytes <= MAX_FEED_RESPONSE_BYTES + chunkSize * 2,
    `Stream should stop right after exceeding limit, got ${producedBytes} bytes`,
  );
});

test("redirect chains over 3 hops abort and null-body mocked Responses fall back safely with byte cap", async (t) => {
  resetFeedTestState(t);

  const visited: string[] = [];

  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = String(input);
    visited.push(url);

    if (url === "https://hops.friend.example/") {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/html" }),
        body: null,
        async text() {
          return `<link rel="alternate" type="application/rss+xml" href="/hop-0.xml"><link rel="alternate" type="application/rss+xml" href="/null-body-feed.xml">`;
        },
      } as unknown as Response;
    }

    for (const hop of [0, 1, 2, 3]) {
      if (url === `https://hops.friend.example/hop-${hop}.xml`) {
        return new Response(null, {
          status: 302,
          headers: { location: `/hop-${hop + 1}.xml` },
        });
      }
    }

    if (url === "https://hops.friend.example/null-body-feed.xml") {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/rss+xml" }),
        body: null,
        async text() {
          return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Null Body Feed</title>
    <link>https://hops.friend.example/</link>
    <description>Fallback</description>
    <item>
      <title>Fallback Entry</title>
      <link>https://hops.friend.example/posts/fallback</link>
    </item>
  </channel>
</rss>`;
        },
      } as unknown as Response;
    }

    return new Response("Not Found", { status: 404 });
  });

  const entries = await getFriendFeedEntries([
    {
      name: "Hops Friend",
      description: "",
      href: "https://hops.friend.example",
      avatarSrc: "",
    },
  ]);

  assert.equal(
    visited.includes("https://hops.friend.example/hop-4.xml"),
    false,
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.title, "Fallback Entry");
});

test("Invalid Date in feed items normalizes to null without throwing", async () => {
  const parsedFeed = parseFeed(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Date Test Feed</title>
    <link>https://dates.friend.example/</link>
    <description>Date test</description>
    <item>
      <title>Post With Invalid Date</title>
      <link>https://dates.friend.example/posts/1</link>
      <pubDate>not-a-valid-date</pubDate>
    </item>
  </channel>
</rss>`);

  const baseItem = parsedFeed.items[0]!;
  const invalidDateItem = {
    title: baseItem.title,
    url: baseItem.url,
    id: baseItem.id,
    authors: baseItem.authors,
    published: new Date("invalid"),
    updated: new Date("invalid"),
  } as unknown as typeof baseItem;

  const entry = toFriendFeedEntry(
    {
      name: "Date Friend",
      description: "",
      href: "https://dates.friend.example",
      avatarSrc: "",
    },
    parsedFeed,
    "https://dates.friend.example/rss.xml",
    invalidDateItem,
  );

  assert.ok(entry);
  assert.equal(entry.publishedAt, null);

  const fallbackValidDate = new Date("2026-04-02T00:00:00.000Z");
  const fallbackItem = {
    title: baseItem.title,
    url: baseItem.url,
    id: baseItem.id,
    authors: baseItem.authors,
    published: new Date("invalid"),
    updated: fallbackValidDate,
  } as unknown as typeof baseItem;

  const fallbackEntry = toFriendFeedEntry(
    {
      name: "Date Friend",
      description: "",
      href: "https://dates.friend.example",
      avatarSrc: "",
    },
    parsedFeed,
    "https://dates.friend.example/rss.xml",
    fallbackItem,
  );

  assert.equal(
    fallbackEntry?.publishedAt?.toISOString(),
    "2026-04-02T00:00:00.000Z",
  );

  const friendFeedSource = await readFile(
    new URL("../src/components/links/FriendFeed.astro", import.meta.url),
    "utf8",
  );
  assert.match(
    friendFeedSource,
    /if\s*\(!date\s*\|\|\s*Number\.isNaN\(date\.getTime\(\)\)\)\s*return\s+null;/,
  );
});

test("projectSchema rejects unsafe schemes while allowing http(s) and root-relative links, and ArticleDetailPage sets noopener noreferrer on external project links", async () => {
  for (const valid of [
    {},
    { projectUrl: "", docUrl: "   " },
    {
      projectUrl: "https://github.com/hanlife02/Astro-star",
      docUrl: "https://hanlife02.github.io/Astro-star-docs/",
    },
    {
      projectUrl: "http://example.com/project",
      docUrl: "/blog/project-overview/",
    },
    {
      projectUrl: "/project/internal-demo",
    },
  ]) {
    const result = projectSchema.safeParse(valid);
    assert.equal(result.success, true, JSON.stringify(valid));
  }

  for (const invalid of [
    { projectUrl: "javascript:alert(1)" },
    { docUrl: "JAVASCRIPT:alert(1)" },
    { projectUrl: "data:text/html,<script>alert(1)</script>" },
    { docUrl: "vbscript:msgbox(1)" },
    { projectUrl: "file:///etc/passwd" },
    { docUrl: "//evil.example/phishing" },
    { projectUrl: "/\\evil.example/phishing" },
    { docUrl: "relative/without/leading-slash" },
  ]) {
    const result = projectSchema.safeParse(invalid);
    assert.equal(result.success, false, JSON.stringify(invalid));
  }

  const articleDetailSource = await readFile(
    new URL(
      "../src/components/content/ArticleDetailPage.astro",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    articleDetailSource,
    /target=\{\/\^https\?:\\\/\\\/\/i\.test\(link\.href\)\s*\?\s*"_blank"\s*:\s*undefined\}/,
  );
  assert.match(
    articleDetailSource,
    /rel=\{\s*\/\^https\?:\\\/\\\/\/i\.test\(link\.href\)\s*\?\s*"noopener noreferrer"\s*:\s*undefined\s*\}/,
  );
});
