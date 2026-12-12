import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { SitemapItem } from "@astrojs/sitemap";
import { parse } from "parse5";
import { site } from "../src/config/site.ts";
import {
  GET as getFavicon,
  resolveFaviconHref,
} from "../src/pages/favicon.ico.ts";
import { resolveContentDates } from "../src/utils/content-dates.ts";
import { resolveContentDescription } from "../src/utils/content-description.ts";
import { hasMathSyntax } from "../src/utils/content-math.ts";
import {
  formatContentDateTime,
  parseContentLocalDateString,
  toContentIsoString,
} from "../src/utils/content-time-zone.ts";
import { createSitemapLastmodSerializer } from "../src/utils/sitemap-lastmod.ts";

const PROJECT_ROOT = process.cwd();
const BUILD_ROOT = join(PROJECT_ROOT, "dist", "client");

type Parse5Node = {
  attrs?: Array<{ name: string; value: string }>;
  childNodes?: Parse5Node[];
  nodeName: string;
  tagName?: string;
  value?: string;
};

function getAttribute(node: Parse5Node | undefined, name: string) {
  return node?.attrs?.find((attribute) => attribute.name === name)?.value;
}

function hasClass(node: Parse5Node | undefined, className: string) {
  return getAttribute(node, "class")?.split(/\s+/).includes(className) ?? false;
}

function findAll(
  node: Parse5Node,
  predicate: (candidate: Parse5Node) => boolean,
  matches: Parse5Node[] = [],
) {
  if (predicate(node)) matches.push(node);
  for (const child of node.childNodes ?? []) {
    findAll(child, predicate, matches);
  }
  return matches;
}

function findOne(
  node: Parse5Node,
  predicate: (candidate: Parse5Node) => boolean,
) {
  return findAll(node, predicate)[0];
}

function getText(node: Parse5Node | undefined): string {
  if (!node) return "";
  if (node.nodeName === "#text") return node.value ?? "";
  return (node.childNodes ?? []).map(getText).join("");
}

function readBuiltPage(routePath: string) {
  const filePath = join(BUILD_ROOT, routePath, "index.html");
  assert.equal(existsSync(filePath), true, `missing built page: ${routePath}`);
  return parse(readFileSync(filePath, "utf8")) as unknown as Parse5Node;
}

test("article header subtitle only renders explicit contentDescription while SEO meta keeps auto-scraped description", () => {
  const articlePageSource = readFileSync(
    join(PROJECT_ROOT, "src/components/content/ArticleDetailPage.astro"),
    "utf8",
  );
  const slugRouteSource = readFileSync(
    join(PROJECT_ROOT, "src/pages/[section]/[slug].astro"),
    "utf8",
  );

  assert.match(articlePageSource, /contentDescription\?:\s*string;/);
  assert.match(
    articlePageSource,
    /visibleDescription\s*&&\s*\(\s*<p class="article-content-description">\{visibleDescription\}<\/p>\s*\)/,
  );
  assert.doesNotMatch(
    articlePageSource,
    /\{description\s*&&\s*<p class="article-content-description">/,
  );
  assert.match(
    slugRouteSource,
    /const contentDescription = articleEntry\.data\.description\?\.trim\(\);/,
  );
  assert.match(slugRouteSource, /contentDescription=\{contentDescription\}/);

  const getVisibleSubtitle = (description?: string) => description?.trim();
  const autoSeoDescription = resolveContentDescription(
    "Opening paragraph that should appear once in body and in meta description.",
    undefined,
    "Fallback site description",
  );
  assert.equal(getVisibleSubtitle(undefined), undefined);
  assert.equal(getVisibleSubtitle("   "), "");
  assert.equal(getVisibleSubtitle("  Explicit summary  "), "Explicit summary");
  assert.equal(
    autoSeoDescription,
    "Opening paragraph that should appear once in body and in meta description.",
  );

  const builtArticle = readBuiltPage("blog/welcome-to-astro-star");
  const subtitle = findOne(builtArticle, (node) =>
    hasClass(node, "article-content-description"),
  );
  assert.equal(
    getText(subtitle).trim(),
    "A starter blog post that shows where your long-form writing can live.",
  );
  const metaDescription = findOne(
    builtArticle,
    (node) =>
      node.tagName === "meta" && getAttribute(node, "name") === "description",
  );
  assert.equal(
    getAttribute(metaDescription, "content"),
    "A starter blog post that shows where your long-form writing can live.",
  );
});

test("every rendered template article contains a single h1 heading", () => {
  const expectedTitles = [
    ["blog/welcome-to-astro-star", "Welcome to Astro-star"],
    ["blog/mdx-rendering-formats", "MDX Rendering Formats"],
    ["note/first-note", "First Note"],
    ["project/astro-star-template", "Astro-star Template"],
  ] as const;

  for (const [routePath, expectedTitle] of expectedTitles) {
    const document = readBuiltPage(routePath);
    const headings = findAll(document, (node) => node.tagName === "h1");
    assert.equal(
      headings.length,
      1,
      `expected exactly one <h1> on ${routePath}, found ${headings.length}`,
    );
    assert.equal(hasClass(headings[0], "article-content-title"), true);
    assert.equal(getText(headings[0]).trim(), expectedTitle);
  }
});

test("quoted and unquoted date-only YAML values resolve to identical Asia/Shanghai timestamps", () => {
  const emptyFallbacks = { createdAt: null, updatedAt: null };
  const fromQuoted = resolveContentDates(
    { createdAt: "2026-01-02", updatedAt: "2026-06-05" },
    emptyFallbacks,
  );
  const fromUnquotedYamlDate = resolveContentDates(
    {
      createdAt: new Date("2026-01-02T00:00:00.000Z"),
      updatedAt: new Date("2026-06-05T00:00:00.000Z"),
    },
    emptyFallbacks,
  );

  assert.ok(fromQuoted.createdAt);
  assert.ok(fromUnquotedYamlDate.createdAt);
  assert.equal(
    fromUnquotedYamlDate.createdAt.getTime(),
    fromQuoted.createdAt.getTime(),
  );
  assert.equal(
    fromUnquotedYamlDate.updatedAt?.getTime(),
    fromQuoted.updatedAt?.getTime(),
  );
  assert.equal(
    formatContentDateTime(fromUnquotedYamlDate.createdAt),
    "Jan 02, 2026, 00:00:00",
  );
  assert.equal(
    toContentIsoString(fromUnquotedYamlDate.createdAt),
    "2026-01-02T00:00:00+08:00",
  );

  const explicitTimestamp = new Date("2026-01-02T06:30:45.000Z");
  const fromExplicitTimestamp = resolveContentDates(
    { createdAt: explicitTimestamp },
    emptyFallbacks,
  );
  assert.equal(
    fromExplicitTimestamp.createdAt?.getTime(),
    explicitTimestamp.getTime(),
  );
});

test("section, tag archive, and homepage routes only count dated entries in buildSectionTags", () => {
  for (const relativePath of [
    "src/pages/[section].astro",
    "src/pages/[section]/tag/[tagSlug].astro",
    "src/server/home-site-stats.ts",
  ]) {
    const source = readFileSync(join(PROJECT_ROOT, relativePath), "utf8");
    assert.match(
      source,
      /buildSectionTags\(\s*section(?:Key)?,\s*datedEntries\.map/,
      `${relativePath} must pass datedEntries to buildSectionTags`,
    );
  }
});

test("generated sitemap includes lastmod on tag routes and excludes published: false with inline YAML comments", (t) => {
  const sitemapXml = readFileSync(join(BUILD_ROOT, "sitemap-0.xml"), "utf8");
  const urlBlocks = sitemapXml.match(/<url>[\s\S]*?<\/url>/g) ?? [];
  const tagUrlBlocks = urlBlocks.filter((block) =>
    /<loc>[^<]*\/(?:blog|note|project)\/tag\/[^<]+\/<\/loc>/.test(block),
  );

  assert.ok(tagUrlBlocks.length >= 3, "expected tag routes in sitemap-0.xml");
  for (const block of tagUrlBlocks) {
    assert.match(
      block,
      /<lastmod>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z<\/lastmod>/,
      `missing <lastmod> in tag sitemap entry: ${block}`,
    );
  }

  const tempRoot = mkdtempSync(join(tmpdir(), "astro-star-sitemap-"));
  t.after(() => {
    rmSync(tempRoot, { force: true, recursive: true });
  });

  mkdirSync(join(tempRoot, "blog"), { recursive: true });
  writeFileSync(
    join(tempRoot, "blog", "live-post.mdx"),
    `---
routeSlug: "live-post"
title: "Live Post"
createdAt: 2026-03-10
published: true # published with inline comment
tags:
  - Astro
  - Web
---

Live body.
`,
    "utf8",
  );
  writeFileSync(
    join(tempRoot, "blog", "draft-post.mdx"),
    `---
routeSlug: "draft-post"
title: "Draft Post"
createdAt: 2026-12-25
published: false # draft with inline comment
tags:
  - Astro
  - Secret
---

Draft body.
`,
    "utf8",
  );

  const serialize = createSitemapLastmodSerializer("https://example.com", {
    contentRoot: tempRoot,
    gitTimestamps: {},
  });
  const expectedIso = parseContentLocalDateString("2026-03-10")?.toISOString();
  assert.ok(expectedIso);

  const item = (path: string) =>
    serialize({ url: `https://example.com${path}` } as SitemapItem);

  assert.equal(item("/blog/live-post/").lastmod, expectedIso);
  assert.equal(item("/blog/tag/astro/").lastmod, expectedIso);
  assert.equal(item("/blog/tag/web/").lastmod, expectedIso);
  assert.equal(item("/blog/").lastmod, expectedIso);
  assert.equal(item("/").lastmod, expectedIso);
  assert.equal(item("/blog/draft-post/").lastmod, undefined);
  assert.equal(item("/blog/tag/secret/").lastmod, undefined);
});

test("favicon.ico route falls back to /site-icon.svg when iconSrc self-references /favicon.ico", async (t) => {
  assert.equal(
    resolveFaviconHref("/favicon.ico", "https://example.com"),
    "/site-icon.svg?v=20260521",
  );
  assert.equal(
    resolveFaviconHref("/favicon.ico?v=custom", "https://example.com"),
    "/site-icon.svg?v=20260521",
  );
  assert.equal(
    resolveFaviconHref("favicon.ico", "https://example.com"),
    "/site-icon.svg?v=20260521",
  );
  assert.equal(
    resolveFaviconHref(
      "https://example.com/favicon.ico",
      "https://example.com",
    ),
    "/site-icon.svg?v=20260521",
  );
  assert.equal(
    resolveFaviconHref("/avatar.webp", "https://example.com"),
    "/avatar.webp?v=20260521",
  );

  const mutableSite = site.site as { iconSrc: string };
  const originalIconSrc = mutableSite.iconSrc;
  t.after(() => {
    mutableSite.iconSrc = originalIconSrc;
  });

  mutableSite.iconSrc = "/favicon.ico";
  let redirectedLocation = "";
  let redirectedStatus = 0;
  await getFavicon({
    redirect(location: string, status?: number) {
      redirectedLocation = location;
      redirectedStatus = status ?? 302;
      return new Response(null, {
        headers: { Location: location },
        status: redirectedStatus,
      });
    },
  } as unknown as Parameters<typeof getFavicon>[0]);

  assert.equal(redirectedStatus, 302);
  assert.equal(redirectedLocation, "/site-icon.svg?v=20260521");
});

test("hasMathSyntax ignores inline code and fenced blocks while detecting inline and display math", () => {
  assert.equal(
    hasMathSyntax("Check `$HOME` and `$PATH` environment variables."),
    false,
  );
  assert.equal(
    hasMathSyntax("``Use `$HOME` and `$PATH` inside double backticks``"),
    false,
  );
  assert.equal(
    hasMathSyntax('```sh\necho "line 1"\necho "$HOME and $PATH"\n$$x^2$$\n```'),
    false,
  );
  assert.equal(hasMathSyntax("~~~tex\n$$E = mc^2$$\n$a + b$\n~~~"), false);
  assert.equal(
    hasMathSyntax('---\ndescription: "$a$ to $b$"\n---\nPlain paragraph.'),
    false,
  );
  assert.equal(hasMathSyntax("Escaped \\$100 and \\$200 prices."), false);

  assert.equal(hasMathSyntax("Inline math $E = mc^2$ renders KaTeX."), true);
  assert.equal(
    hasMathSyntax("Shell `$HOME` plus real formula $x + 1 = 2$."),
    true,
  );
  assert.equal(hasMathSyntax("Display block:\n\n$$\n\\int_0^1 x dx\n$$"), true);
  assert.equal(hasMathSyntax("LaTeX delimiter \\(a^2 + b^2\\)."), true);

  const fixedPageSource = readFileSync(
    join(PROJECT_ROOT, "src/components/content/FixedCollectionPage.astro"),
    "utf8",
  );
  assert.match(
    fixedPageSource,
    /includeKatexStyles=\{hasMathSyntax\(pageSource\)\}/,
  );
  for (const pageFile of ["src/pages/about.astro", "src/pages/links.astro"]) {
    const pageSource = readFileSync(join(PROJECT_ROOT, pageFile), "utf8");
    assert.match(pageSource, /<FixedCollectionPage\b/);
  }
});
