import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { extractConfig, extractRssLanguage } from "./config-extract.mjs";
import { applyConfig } from "./config-apply.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VALID_SOCIAL_LINK_IDS = new Set([
  "mail",
  "github",
  "bilibili",
  "telegram",
  "instagram",
]);

function writeFixtureFile(rootDir, relativePath, content) {
  const fullPath = join(rootDir, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf-8");
}

function createTempWorkspace(t) {
  const dir = mkdtempSync(join(tmpdir(), "astro-star-config-test-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  cpSync(join(ROOT, "src/types/social.ts"), join(dir, "src/types/social.ts"));
  cpSync(join(ROOT, "src/pages/rss.xml.ts"), join(dir, "src/pages/rss.xml.ts"));
  return dir;
}

test("config:extract -> config:apply round-trips articleActions & rssLanguage without mutating rss.xml.ts or leaking dead fields", async (t) => {
  const extractDir = createTempWorkspace(t);
  const customArticleActions = {
    license: {
      name: "Custom Attribution License 1.0",
      href: "https://personal.example.net/license",
      statement: "Custom personal license statement for round-trip testing.",
    },
    reward: {
      wechatQrSrc: "/reward/personal-wechat.webp",
      alipayQrSrc: "/reward/personal-alipay.webp",
    },
  };

  writeFixtureFile(
    extractDir,
    "src/config/site.ts",
    `export const site = ${JSON.stringify(
      {
        profile: {
          name: "Personal Author",
          email: "legacy-dead@example.net",
          githubUsername: "legacy-dead-handle",
          avatarSrc: "/avatar.webp",
          bio: "Personal bio line.",
          intro: "Personal intro paragraph.",
          bilibiliId: "999999",
          cloudMusicId: "888888",
          signatureSvg:
            '<svg width="10" height="10" xmlns="http://www.w3.org/2000/svg"><path d="M 0 0 L 10 10"/></svg>',
        },
        site: {
          name: "Personal Site",
          url: "https://personal.example.net",
          description: "Personal site description.",
          iconSrc: "/site-icon.svg",
          rssLanguage: "en-US",
          startYear: 2022,
          footer: {
            name: "Personal Footer",
            repoHref: "https://github.com/personal-user/personal-repo",
          },
          beian: {
            icp: { text: "ICP-20260001", href: "https://beian.miit.gov.cn/" },
            moe: { text: "MOE-20260002", href: "https://icp.gov.moe/" },
          },
          monitorLinks: ["https://legacy-monitor.example.net"],
          codeRainKeywords: ["PersonalKeyword"],
          nav: [{ label: "Blog", href: "/blog/" }],
        },
        articleActions: customArticleActions,
      },
      null,
      2,
    )} as const;\n`,
  );

  writeFixtureFile(
    extractDir,
    "src/config/links.ts",
    [
      `export const linkApplyOwner = ${JSON.stringify({
        name: "Personal Author",
        description: "Personal apply description",
        href: "https://personal.example.net",
        avatarSrc: "https://personal.example.net/avatar.webp",
      })};`,
      `export const friendLinks = ${JSON.stringify([
        {
          name: "Personal Friend",
          description: "Friend site",
          href: "https://friend.example.net",
          avatarSrc: "https://friend.example.net/avatar.png",
        },
      ])};`,
      `export const lostLinks = ${JSON.stringify([
        {
          name: "Personal Lost Link",
          description: "Offline site",
          href: "https://lost.example.net",
        },
      ])};`,
    ].join("\n"),
  );

  writeFixtureFile(
    extractDir,
    "src/config/social.ts",
    [
      `export const socialLinks = ${JSON.stringify([
        {
          id: "github",
          icon: "github",
          name: "GitHub",
          href: "https://github.com/personal-user",
          handle: "personal-user",
          enabled: true,
        },
        {
          id: "mail",
          icon: "mail",
          name: "Mail",
          href: "mailto:personal@example.net",
          handle: "personal@example.net",
          enabled: true,
        },
      ])};`,
      `export const socialDisplay = { home: ["github", "mail"] } as const;`,
    ].join("\n"),
  );

  writeFixtureFile(
    extractDir,
    "src/config/search.ts",
    [
      `export const algoliaSiteSearchConfig = ${JSON.stringify({
        applicationId: "PERSONAL_APP_ID",
        apiKey: "PERSONAL_SEARCH_API_KEY",
        indexName: "personal_index",
        attributes: {
          primaryText: "headline",
          secondaryText: "excerpt",
          tertiaryText: "url",
          url: "url",
        },
        darkMode: false,
      })};`,
      `export const algoliaCrawlerVerification = "PERSONAL_CRAWLER_TOKEN";`,
    ].join("\n"),
  );

  writeFixtureFile(
    extractDir,
    "src/content/blog/personal/my-post.mdx",
    "---\ntitle: My Personal Post\ndescription: Kept across restore\n---\n\nHello!\n",
  );
  writeFixtureFile(
    extractDir,
    "src/content/moment/personal/my-photo.md",
    "---\ntitle: My Personal Photo\nimage: ./images/01.webp\n---\n",
  );

  await extractConfig({ rootDir: extractDir });

  const extractedJson = JSON.parse(
    readFileSync(join(extractDir, "src/data/user-config.json"), "utf-8"),
  );
  assert.deepEqual(extractedJson.articleActions, customArticleActions);
  assert.equal(extractedJson.rss.language, "en-US");
  for (const deadProfileKey of [
    "email",
    "githubUsername",
    "bilibiliId",
    "cloudMusicId",
  ]) {
    assert.equal(
      deadProfileKey in extractedJson.profile,
      false,
      `unexpected legacy profile.${deadProfileKey}`,
    );
  }
  assert.equal("monitorLinks" in extractedJson.site, false);

  // Prepare applyDir with template starter content that should be removed before archive extraction
  const applyDir = createTempWorkspace(t);
  writeFixtureFile(
    applyDir,
    "src/content/blog/template/welcome-to-astro-star.mdx",
    "---\ntitle: Starter 1\ndescription: Demo\n---\n",
  );
  writeFixtureFile(
    applyDir,
    "src/content/blog/template/hidden-draft-example.mdx",
    "---\ntitle: Starter 2\ndescription: Demo\n---\n",
  );
  writeFixtureFile(
    applyDir,
    "src/content/note/thoughts/first-note.mdx",
    "---\ntitle: Starter Note\n---\n",
  );
  writeFixtureFile(
    applyDir,
    "src/content/project/astro-star-template.mdx",
    "---\nrouteSlug: astro-star\ntitle: Starter Project\ndescription: Demo\n---\n",
  );
  writeFixtureFile(
    applyDir,
    "src/content/moment/template/2026-03-starlight-observatory.md",
    "---\ntitle: Starter Moment\nimage: ./images/01.webp\n---\n",
  );

  mkdirSync(join(applyDir, "src/data"), { recursive: true });
  cpSync(
    join(extractDir, "src/data/user-config.json"),
    join(applyDir, "src/data/user-config.json"),
  );
  cpSync(
    join(extractDir, "src/data/user-content.tar.gz"),
    join(applyDir, "src/data/user-content.tar.gz"),
  );

  const rssFilePath = join(applyDir, "src/pages/rss.xml.ts");
  const rssContentBefore = readFileSync(rssFilePath, "utf-8");
  const rssMtimeBefore = statSync(rssFilePath).mtimeMs;

  await applyConfig({ rootDir: applyDir, format: true });

  // Verify rss.xml.ts was NOT modified
  assert.equal(readFileSync(rssFilePath, "utf-8"), rssContentBefore);
  assert.equal(statSync(rssFilePath).mtimeMs, rssMtimeBefore);

  // Verify site.ts round-tripped articleActions, rssLanguage, single-quoted signatureSvg, and no legacy keys
  const appliedSiteSource = readFileSync(
    join(applyDir, "src/config/site.ts"),
    "utf-8",
  );
  assert.match(appliedSiteSource, /signatureSvg:\s*'([^']+)'/);

  const { site: appliedSite } = await import(
    pathToFileURL(join(applyDir, "src/config/site.ts")).href
  );
  assert.deepEqual(appliedSite.articleActions, customArticleActions);
  assert.equal(appliedSite.site.rssLanguage, "en-US");
  for (const deadProfileKey of [
    "email",
    "githubUsername",
    "bilibiliId",
    "cloudMusicId",
  ]) {
    assert.equal(deadProfileKey in appliedSite.profile, false);
  }
  assert.equal("monitorLinks" in appliedSite.site, false);

  const { socialDisplay: appliedSocialDisplay } = await import(
    pathToFileURL(join(applyDir, "src/config/social.ts")).href
  );
  assert.deepEqual(appliedSocialDisplay, { home: ["github", "mail"] });
  assert.equal("about" in appliedSocialDisplay, false);

  // Verify starter template content was removed while personal content was extracted
  assert.equal(existsSync(join(applyDir, "src/content/blog/template")), false);
  assert.equal(
    existsSync(join(applyDir, "src/content/note/thoughts/first-note.mdx")),
    false,
  );
  assert.equal(
    existsSync(join(applyDir, "src/content/project/astro-star-template.mdx")),
    false,
  );
  assert.equal(
    existsSync(join(applyDir, "src/content/moment/template")),
    false,
  );
  assert.equal(
    existsSync(join(applyDir, "src/content/blog/personal/my-post.mdx")),
    true,
  );
  assert.equal(
    existsSync(join(applyDir, "src/content/moment/personal/my-photo.md")),
    true,
  );

  // Also verify user-config.example.json leaked zero personal values and applies cleanly
  const exampleRaw = readFileSync(
    join(extractDir, "src/data/user-config.example.json"),
    "utf-8",
  );
  for (const secret of [
    "personal.example.net",
    "Personal Author",
    "ICP-20260001",
    "MOE-20260002",
    "PERSONAL_APP_ID",
    "PERSONAL_SEARCH_API_KEY",
    "personal_index",
    "PERSONAL_CRAWLER_TOKEN",
    "/reward/personal-wechat.webp",
    "/reward/personal-alipay.webp",
    "Personal Friend",
    "Personal Lost Link",
    "Custom Attribution License 1.0",
    "M 0 0 L 10 10",
  ]) {
    assert.equal(
      exampleRaw.includes(secret),
      false,
      `user-config.example.json must not leak personal string: ${secret}`,
    );
  }

  const exampleApplyDir = createTempWorkspace(t);
  mkdirSync(join(exampleApplyDir, "src/data"), { recursive: true });
  cpSync(
    join(extractDir, "src/data/user-config.example.json"),
    join(exampleApplyDir, "src/data/user-config.json"),
  );

  await applyConfig({ rootDir: exampleApplyDir, format: true });

  const { site: exampleSite } = await import(
    pathToFileURL(join(exampleApplyDir, "src/config/site.ts")).href
  );
  const { friendLinks, lostLinks } = await import(
    pathToFileURL(join(exampleApplyDir, "src/config/links.ts")).href
  );
  const { socialLinks, socialDisplay } = await import(
    pathToFileURL(join(exampleApplyDir, "src/config/social.ts")).href
  );
  const { algoliaSiteSearchConfig, isAlgoliaSiteSearchConfigured } =
    await import(
      pathToFileURL(join(exampleApplyDir, "src/config/search.ts")).href
    );

  assert.equal(new URL(exampleSite.site.url).href, "https://example.com/");
  assert.equal(exampleSite.site.iconSrc, "/site-icon.svg");
  assert.equal(exampleSite.profile.avatarSrc, "/avatar.svg");
  assert.equal(exampleSite.site.rssLanguage, "zh-cn");
  assert.equal(exampleSite.articleActions.reward.wechatQrSrc, "");
  assert.equal(exampleSite.articleActions.reward.alipayQrSrc, "");
  assert.ok(exampleSite.articleActions.license.name.length > 0);
  assert.ok(new URL(exampleSite.articleActions.license.href));
  assert.deepEqual(friendLinks, []);
  assert.deepEqual(lostLinks, []);
  assert.ok(socialLinks.length > 0);
  for (const link of socialLinks) {
    assert.ok(
      VALID_SOCIAL_LINK_IDS.has(link.id),
      `expected valid SocialLinkId, got ${link.id}`,
    );
    assert.ok(link.href.length > 0);
  }
  assert.deepEqual(socialDisplay, { home: ["github", "mail"] });
  assert.equal(algoliaSiteSearchConfig.attributes.primaryText, "headline");
  assert.equal(isAlgoliaSiteSearchConfigured, false);
});

test("extractRssLanguage prefers site.site.rssLanguage and falls back to legacy rss.xml.ts literal only when absent", (t) => {
  const legacyDir = createTempWorkspace(t);
  writeFixtureFile(
    legacyDir,
    "src/pages/rss.xml.ts",
    'export const customData = "<language>ja-JP</language>";\n',
  );

  assert.equal(
    extractRssLanguage({ site: { rssLanguage: "fr-FR" } }, legacyDir),
    "fr-FR",
  );
  assert.equal(extractRssLanguage({ site: {} }, legacyDir), "ja-JP");

  const dynamicDir = createTempWorkspace(t);
  assert.equal(extractRssLanguage({ site: {} }, dynamicDir), "zh-cn");
});

test("rss route, sync workflow, and config-apply adhere to boundary and cleanup policies", () => {
  const rssRouteSource = readFileSync(
    join(ROOT, "src/pages/rss.xml.ts"),
    "utf-8",
  );
  const syncWorkflowSource = readFileSync(
    join(ROOT, ".github/workflows/sync-main-to-ethan.yml"),
    "utf-8",
  );
  const configApplySource = readFileSync(
    join(ROOT, "scripts/config-apply.mjs"),
    "utf-8",
  );

  assert.match(rssRouteSource, /\.rssLanguage \|\| "zh-cn"/);
  assert.match(rssRouteSource, /<language>\$\{rssLanguage\}<\/language>/);

  assert.match(syncWorkflowSource, /^\s+src\/content\/blog\/template$/m);
  assert.doesNotMatch(
    syncWorkflowSource,
    /src\/content\/blog\/template\/welcome-to-astro-star\.mdx/,
  );

  assert.match(configApplySource, /execFileSync/);
  assert.doesNotMatch(configApplySource, /\bexecSync\b/);
  assert.doesNotMatch(configApplySource, /src\/pages\/rss\.xml\.ts/);
});
