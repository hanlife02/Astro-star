import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import { site } from "../src/config/site.ts";
import {
  compareSectionEntries,
  groupItemsByYear,
  resolvePublishedSectionEntries,
  toArchiveArticleItem,
} from "../src/utils/content-archive.ts";

const readSource = (relativePath) =>
  readFile(new URL(`../${relativePath}`, import.meta.url), "utf8");

const pathExists = (relativePath) =>
  access(new URL(`../${relativePath}`, import.meta.url)).then(
    () => true,
    () => false,
  );

function splitTopLevelSelectors(selectorList) {
  const selectors = [];
  let current = "";
  let depth = 0;

  for (const char of selectorList) {
    if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);

    if (char === "," && depth === 0) {
      if (current.trim()) selectors.push(current.trim());
      current = "";
      continue;
    }

    current += char;
  }

  if (current.trim()) {
    selectors.push(current.trim());
  }

  return selectors;
}

function extractCssRuleSelectors(cssSource) {
  const withoutComments = cssSource.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [];
  let token = "";

  for (const char of withoutComments) {
    if (char === "{") {
      const header = token.trim();
      token = "";
      if (header && !header.startsWith("@")) {
        selectors.push(...splitTopLevelSelectors(header));
      }
      continue;
    }

    if (char === "}") {
      token = "";
      continue;
    }

    token += char;
  }

  return selectors;
}

test("FixedCollectionPage is shared by about.astro and links.astro without duplicated boilerplate", async () => {
  const [fixedPageSource, aboutSource, linksSource] = await Promise.all([
    readSource("src/components/content/FixedCollectionPage.astro"),
    readSource("src/pages/about.astro"),
    readSource("src/pages/links.astro"),
  ]);

  assert.match(fixedPageSource, /getCollection\("page"\)/);
  assert.match(fixedPageSource, /<DocumentDetailPage/);
  assert.match(fixedPageSource, /<ContentMetadata/);
  assert.match(fixedPageSource, /<WalineComments/);

  for (const [pageSource, entryId, routePath] of [
    [aboutSource, "about", "/about/"],
    [linksSource, "links", "/links/"],
  ]) {
    assert.match(
      pageSource,
      /import FixedCollectionPage from "\.\.\/components\/content\/FixedCollectionPage\.astro";/,
    );
    assert.match(pageSource, /export const prerender = true;/);
    assert.match(pageSource, new RegExp(`entryId="${entryId}"`));
    assert.match(pageSource, new RegExp(`routePath="${routePath}"`));
    assert.doesNotMatch(
      pageSource,
      /getGitTimestamps|resolveContentDates|WalineComments|ContentMetadata/,
    );
  }
});

test("content-archive helpers resolve published entries deterministically and group by year", async () => {
  const entries = [
    {
      id: "draft-post",
      data: {
        title: "Draft Post",
        createdAt: "2026-04-01",
        published: false,
      },
    },
    {
      id: "zeta-post",
      data: {
        title: "Zeta Post",
        createdAt: "2026-03-10",
      },
    },
    {
      id: "alpha-post",
      data: {
        title: "Alpha Post",
        createdAt: "2026-03-10",
      },
    },
    {
      id: "older-post",
      data: {
        title: "Older Post",
        routeSlug: "custom-older",
        updatedAt: "2025-11-20",
      },
    },
  ];

  const resolved = resolvePublishedSectionEntries("blog", entries, () => ({
    createdAt: null,
    updatedAt: null,
  }));

  assert.deepEqual(
    resolved.map((item) => ({
      href: item.href,
      title: item.title,
      year: item.year,
    })),
    [
      { href: "/blog/alpha-post/", title: "Alpha Post", year: "2026" },
      { href: "/blog/zeta-post/", title: "Zeta Post", year: "2026" },
      { href: "/blog/custom-older/", title: "Older Post", year: "2025" },
    ],
  );
  assert.ok(compareSectionEntries(resolved[0], resolved[1]) < 0);

  const yearGroups = groupItemsByYear(resolved.map(toArchiveArticleItem));
  assert.deepEqual(
    yearGroups.map((group) => ({
      year: group.year,
      hrefs: group.articles.map((article) => article.href),
    })),
    [
      {
        year: "2026",
        hrefs: ["/blog/alpha-post/", "/blog/zeta-post/"],
      },
      {
        year: "2025",
        hrefs: ["/blog/custom-older/"],
      },
    ],
  );

  for (const consumerPath of [
    "src/pages/index.astro",
    "src/pages/[section].astro",
    "src/pages/[section]/tag/[tagSlug].astro",
    "src/utils/adjacent-articles.ts",
    "src/utils/rss-items.ts",
  ]) {
    const consumerSource = await readSource(consumerPath);
    assert.match(consumerSource, /content-archive/);
  }
});

test("dead content page entrance script/CSS and orphaned ArticleInfoCard are removed", async () => {
  assert.equal(
    await pathExists("src/scripts/home-shell-content-page-entrance.ts"),
    false,
  );
  assert.equal(
    await pathExists("src/components/content/ArticleInfoCard.astro"),
    false,
  );

  const [
    homeShellScriptsSource,
    tocScriptSource,
    contentPageCss,
    tocPanelCss,
    collectionPageCss,
  ] = await Promise.all([
    readSource("src/components/layout/HomeShellScripts.astro"),
    readSource("src/scripts/home-shell-content-toc.ts"),
    readSource("src/style/pages/content-page.css"),
    readSource("src/style/components/content/toc-panel.css"),
    readSource("src/style/components/content/collection-page.css"),
  ]);

  assert.doesNotMatch(
    homeShellScriptsSource,
    /home-shell-content-page-entrance|initHomeShellContentPageEntrance/,
  );
  assert.doesNotMatch(
    tocScriptSource,
    /CONTENT_TOC_REFRESH_EVENT|content-toc:refresh|tocEntranceSettled/,
  );
  assert.doesNotMatch(contentPageCss, /data-page-entrance="ready"/);
  assert.doesNotMatch(tocPanelCss, /data-toc-entrance="ready"/);
  assert.doesNotMatch(collectionPageCss, /\.listing-(?:header|group|card)/);
});

test("AppPanelIcon and SocialLinkId support wechat and youtube, and 404.astro derives actions from site.site.nav", async () => {
  const [socialTypesSource, appPanelIconSource, notFoundSource] =
    await Promise.all([
      readSource("src/types/social.ts"),
      readSource("src/components/ui/icons/AppPanelIcon.astro"),
      readSource("src/pages/404.astro"),
    ]);

  assert.match(socialTypesSource, /"wechat"/);
  assert.match(socialTypesSource, /"youtube"/);
  assert.match(
    appPanelIconSource,
    /import WechatIcon from "\.\/WechatIcon\.astro";/,
  );
  assert.match(
    appPanelIconSource,
    /import YoutubeIcon from "\.\/YoutubeIcon\.astro";/,
  );
  assert.match(appPanelIconSource, /<WechatIcon \/>/);
  assert.match(appPanelIconSource, /<YoutubeIcon \/>/);

  assert.match(notFoundSource, /site\.site\.nav\.map/);
  assert.doesNotMatch(notFoundSource, /href="\/blog\/"/);
  assert.ok(site.site.nav.length > 0);
});

test("SubscriptionDialog and CodeTime externalize stylesheets without unscoped global selectors", async () => {
  const [
    subscriptionDialogSource,
    subscriptionDialogCss,
    codeTimeSource,
    codeTimeCss,
  ] = await Promise.all([
    readSource("src/components/common/SubscriptionDialog.astro"),
    readSource("src/style/components/common/subscription-dialog.css"),
    readSource("src/components/home/CodeTime.astro"),
    readSource("src/style/components/home/codetime.css"),
  ]);

  assert.match(
    subscriptionDialogSource,
    /import "\.\.\/\.\.\/style\/components\/common\/subscription-dialog\.css";/,
  );
  assert.doesNotMatch(subscriptionDialogSource, /<style[\s>]/);

  assert.match(
    codeTimeSource,
    /import "\.\.\/\.\.\/style\/components\/home\/codetime\.css";/,
  );
  assert.doesNotMatch(codeTimeSource, /<style[\s>]|codeTimeStyles/);
  assert.match(codeTimeCss, /\.codetime-link\s*\{/);

  assert.doesNotMatch(subscriptionDialogCss, /:global\(/);
  const selectors = extractCssRuleSelectors(subscriptionDialogCss);
  assert.ok(selectors.length > 0);
  for (const selector of selectors) {
    assert.match(
      selector,
      /^(?:subscription-dialog|#subscription-dialog)(?:$|[\s:#.[>])/,
      `Expected selector in subscription-dialog.css to be scoped under subscription-dialog or #subscription-dialog, got: ${selector}`,
    );
  }
});
