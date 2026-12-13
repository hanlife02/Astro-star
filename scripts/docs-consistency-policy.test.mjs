import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import test from "node:test";

const repositoryRoot = new URL("../", import.meta.url);

function readRepoFile(relativePath) {
  return readFile(new URL(relativePath, repositoryRoot), "utf8");
}

function extractFrontmatterOrder(source) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return undefined;
  const orderLine = match[1].match(/^order:\s*(\d+)\s*$/m);
  return orderLine ? Number(orderLine[1]) : undefined;
}

test("FooterMeta guards optional beian fields safely", async () => {
  const footerSource = await readRepoFile(
    "src/components/common/FooterMeta.astro",
  );

  assert.match(footerSource, /site\.site\.beian\?\.icp/);
  assert.match(footerSource, /site\.site\.beian\?\.moe/);
  assert.match(footerSource, /Boolean\(item\?\.text && item\?\.href\)/);
});

test("config docs match the 4 real src/config files without deleted about.ts or linksPage", async () => {
  const [enConfigDoc, zhConfigDoc] = await Promise.all([
    readRepoFile("docs/deploy/config.md"),
    readRepoFile("docs/zh/deploy/config.md"),
  ]);

  for (const [label, doc] of [
    ["docs/deploy/config.md", enConfigDoc],
    ["docs/zh/deploy/config.md", zhConfigDoc],
  ]) {
    assert.doesNotMatch(
      doc,
      /about\.ts|linksPage|githubUsername|bilibiliId|cloudMusicId|codetime:/,
      `${label} must not reference removed config files or fields`,
    );
    assert.doesNotMatch(
      doc,
      /remove the entire beian field|删除整个 beian 字段/,
      `${label} must not tell users to delete beian`,
    );
    for (const token of [
      "site.ts",
      "social.ts",
      "links.ts",
      "search.ts",
      "src/content/page/about.mdx",
      "src/content/page/links.mdx",
      "linkApplyOwner",
      "socialDisplay",
      "CODETIME_TOKEN",
      "algoliaCrawlerVerification",
    ]) {
      assert.ok(doc.includes(token), `${label} should document ${token}`);
    }
  }
});

test("content docs list valid page background enums and ./images/ article image storage", async () => {
  const [enContentDoc, zhContentDoc] = await Promise.all([
    readRepoFile("docs/creation/content.md"),
    readRepoFile("docs/zh/creation/content.md"),
  ]);

  for (const [label, doc] of [
    ["docs/creation/content.md", enContentDoc],
    ["docs/zh/creation/content.md", zhContentDoc],
  ]) {
    assert.doesNotMatch(
      doc,
      /`snow`|\bsnow\b/i,
      `${label} must not list invalid snow background`,
    );
    for (const bg of [
      "`home`",
      "`code-rain`",
      "`constellation`",
      "`content`",
      "`moment`",
    ]) {
      assert.ok(doc.includes(bg), `${label} should list ${bg} background`);
    }
    assert.match(
      doc,
      /\.\/images\//,
      `${label} should instruct storing article images under ./images/`,
    );
    assert.doesNotMatch(
      doc,
      /Article images:.*public\/figures\/|文章图片：.*public\/figures\//,
      `${label} must not instruct storing article images in public/figures/`,
    );
  }
});

test("deploy docs separate Repository Variables from Secrets and document subscriptions", async () => {
  const [enDeployDoc, zhDeployDoc] = await Promise.all([
    readRepoFile("docs/deploy/deploy.md"),
    readRepoFile("docs/zh/deploy/deploy.md"),
  ]);

  for (const [label, doc] of [
    ["docs/deploy/deploy.md", enDeployDoc],
    ["docs/zh/deploy/deploy.md", zhDeployDoc],
  ]) {
    const variablesSplitIndex = doc.indexOf("Repository Variables");
    assert.notEqual(
      variablesSplitIndex,
      -1,
      `${label} must include a dedicated Repository Variables section`,
    );

    const secretsPortion = doc.slice(0, variablesSplitIndex);
    const variablesPortion = doc.slice(variablesSplitIndex);

    for (const secretName of [
      "SSH_HOST",
      "SSH_PRIVATE_KEY",
      "WALINE_SERVER_URL",
      "GH_TOKEN",
      "CODETIME_TOKEN",
      "SUBSCRIPTIONS_SMTP_PASSWORD",
      "SUBSCRIPTIONS_TELEGRAM_BOT_TOKEN",
      "SUBSCRIPTIONS_TELEGRAM_WEBHOOK_SECRET",
      "MOMENT_ADMIN_SECRET",
    ]) {
      assert.ok(
        secretsPortion.includes(`\`${secretName}\``),
        `${label} should list ${secretName} under Repository Secrets`,
      );
    }

    for (const variableName of [
      "SSH_USER",
      "SSH_PORT",
      "DEPLOY_PATH",
      "PM2_APP_NAME",
      "APP_PORT",
      "SUBSCRIPTIONS_BARK",
      "SUBSCRIPTIONS_DB_PATH",
      "SUBSCRIPTIONS_SMTP_HOST",
      "SUBSCRIPTIONS_SMTP_PORT",
      "SUBSCRIPTIONS_SMTP_FROM",
      "SUBSCRIPTIONS_TELEGRAM_BOT_USERNAME",
      "MOMENT_DATA_DIR",
    ]) {
      assert.equal(
        secretsPortion.includes(`| \`${variableName}\``),
        false,
        `${label} must not list Variable ${variableName} in the Secrets table`,
      );
      assert.ok(
        variablesPortion.includes(`| \`${variableName}\``),
        `${label} should list ${variableName} in the Repository Variables table`,
      );
    }

    assert.ok(
      doc.includes("./register-telegram-webhook.mjs"),
      `${label} should document ./register-telegram-webhook.mjs`,
    );
  }
});

test("English Waline doc uses English anchor and VitePress sections have unique sidebar orders", async () => {
  const enWalineDoc = await readRepoFile("docs/deploy/waline.md");

  assert.ok(
    enWalineDoc.includes("./deploy#_5-set-up-actions-secrets"),
    "docs/deploy/waline.md should link to ./deploy#_5-set-up-actions-secrets",
  );
  assert.doesNotMatch(
    enWalineDoc,
    /[\u4e00-\u9fff]/,
    "docs/deploy/waline.md must not contain Chinese characters or anchors",
  );

  for (const prefix of ["docs", "docs/zh"]) {
    for (const section of ["theme", "deploy", "creation", "develop"]) {
      const dirUrl = new URL(`${prefix}/${section}/`, repositoryRoot);
      const entries = await readdir(dirUrl, { withFileTypes: true });
      const seenOrders = new Map();

      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
        const relPath = `${prefix}/${section}/${entry.name}`;
        const source = await readRepoFile(relPath);
        const order = extractFrontmatterOrder(source);
        if (order === undefined) continue;

        assert.equal(
          seenOrders.has(order),
          false,
          `duplicate frontmatter order ${order} between ${seenOrders.get(order)} and ${relPath}`,
        );
        seenOrders.set(order, relPath);
      }
    }
  }
});

test("README badges match package.json versions, agent rules are unified, and obsolete category screenshots are removed", async () => {
  const [
    packageSource,
    enReadme,
    zhReadme,
    enDocsIndex,
    zhDocsIndex,
    agentsDoc,
    claudeDoc,
  ] = await Promise.all([
    readRepoFile("package.json"),
    readRepoFile("README.md"),
    readRepoFile("README-zh-CN.md"),
    readRepoFile("docs/index.md"),
    readRepoFile("docs/zh/index.md"),
    readRepoFile("AGENTS.md"),
    readRepoFile("CLAUDE.md"),
  ]);

  const pkg = JSON.parse(packageSource);
  const astroMajor = pkg.dependencies.astro
    .replace(/^[^\d]*/, "")
    .split(".")[0];
  const pnpmMatch = pkg.packageManager.match(/^pnpm@(\d+\.\d+)\./);
  assert.ok(
    pnpmMatch,
    "packageManager must declare pnpm@<major>.<minor>.<patch>",
  );
  const pnpmMajorMinor = pnpmMatch[1];

  for (const [label, readme] of [
    ["README.md", enReadme],
    ["README-zh-CN.md", zhReadme],
  ]) {
    assert.ok(
      readme.includes(`badge/Astro-${astroMajor}.x-`),
      `${label} Astro badge must match Astro ${astroMajor}.x`,
    );
    assert.ok(
      readme.includes(`badge/pnpm-${pnpmMajorMinor}.x-`),
      `${label} pnpm badge must match pnpm ${pnpmMajorMinor}.x`,
    );
  }

  assert.match(enDocsIndex, new RegExp(`Astro ${astroMajor}\\b`));
  assert.match(zhDocsIndex, new RegExp(`Astro ${astroMajor}\\b`));

  assert.equal(
    agentsDoc,
    claudeDoc,
    "AGENTS.md and CLAUDE.md should remain unified",
  );
  assert.match(agentsDoc, /package\.json/);
  assert.match(agentsDoc, /\.\/images\//);
  assert.match(agentsDoc, /public\/friend-avatars\//);

  for (const removedScreenshot of [
    "figures/Blog-Categories.png",
    "docs/public/figures/Blog-Categories.png",
  ]) {
    await assert.rejects(access(new URL(removedScreenshot, repositoryRoot)), {
      code: "ENOENT",
    });
  }
});

test("bilingual docs and repository guides document the Moment route and moment collection", async () => {
  const [
    enStructure,
    zhStructure,
    enContent,
    zhContent,
    enReadme,
    zhReadme,
    contributing,
  ] = await Promise.all([
    readRepoFile("docs/theme/structure.md"),
    readRepoFile("docs/zh/theme/structure.md"),
    readRepoFile("docs/creation/content.md"),
    readRepoFile("docs/zh/creation/content.md"),
    readRepoFile("README.md"),
    readRepoFile("README-zh-CN.md"),
    readRepoFile("CONTRIBUTING.md"),
  ]);

  for (const [label, doc] of [
    ["docs/theme/structure.md", enStructure],
    ["docs/zh/theme/structure.md", zhStructure],
    ["README.md", enReadme],
    ["README-zh-CN.md", zhReadme],
    ["CONTRIBUTING.md", contributing],
  ]) {
    assert.match(doc, /`\/moment`/, `${label} should list the /moment route`);
    assert.match(
      doc,
      /\bmoment\b/,
      `${label} should mention the moment collection`,
    );
  }

  for (const [label, doc] of [
    ["docs/creation/content.md", enContent],
    ["docs/zh/creation/content.md", zhContent],
  ]) {
    assert.match(
      doc,
      /├── moment\//,
      `${label} should include moment/ in content directory tree`,
    );
    assert.match(doc, /\btakenAt\b/, `${label} should document takenAt`);
  }
});
