import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isPublishedFrontmatter } from "../src/utils/content-visibility.ts";
import {
  collectGitTimestamps,
  parseBatchGitLogTimestamps,
} from "./generate-git-timestamps.ts";
import { syncSignatureAsset } from "./generate-signature-asset.ts";
import {
  extractText,
  fallbackText,
  getGitTimestamps,
  parseFrontmatter,
  splitByByteLimit,
  trimToByteLimit,
} from "./sync-algolia-index.ts";

const BUILD_CLIENT_ROOT = join(process.cwd(), "dist", "client");

function collectPageCss(htmlRelativePath: string): string {
  const htmlPath = join(BUILD_CLIENT_ROOT, htmlRelativePath);
  assert.equal(existsSync(htmlPath), true, `Missing built HTML: ${htmlPath}`);

  const html = readFileSync(htmlPath, "utf8");
  const inlineStyles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
    .map((match) => match[1])
    .join("\n");

  const linkedStyles = [
    ...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/gi),
  ]
    .map((match) => match[0].match(/\bhref="([^"]+)"/i)?.[1] ?? "")
    .filter((href) => href.startsWith("/_astro/"))
    .map((href) => readFileSync(join(BUILD_CLIENT_ROOT, href), "utf8"))
    .join("\n");

  return `${inlineStyles}\n${linkedStyles}`;
}

test("parseFrontmatter strips UTF-8 BOM and prevents published: false drafts from leaking", () => {
  const bomDraft =
    "\uFEFF---\r\ntitle: Hidden BOM Draft\r\npublished: false\r\n---  \r\nSecret draft body";
  const parsed = parseFrontmatter(bomDraft);

  assert.equal(parsed.frontmatter.title, "Hidden BOM Draft");
  assert.equal(parsed.frontmatter.published, false);
  assert.equal(isPublishedFrontmatter(parsed.frontmatter), false);
  assert.equal(parsed.body, "Secret draft body");

  const emptyFrontmatter = parseFrontmatter("\uFEFF---\n---\nPlain body");
  assert.deepEqual(emptyFrontmatter.frontmatter, {});
  assert.equal(emptyFrontmatter.body, "Plain body");

  const fakeClosingLine = parseFrontmatter(
    "---\ntitle: Unclosed\n---not-a-closing-fence\nBody",
  );
  assert.deepEqual(fakeClosingLine.frontmatter, {});
});

test("extractText parses standard .md files with HTML comments without breaking hyphenated terms", () => {
  const markdownSource = [
    "<!-- internal editorial note: a > b -->",
    "",
    "Welcome to Astro-star with full UTF-8 and SSR-ready indexing.",
    "",
    "<br>",
    "",
    "- Built-in client-side search",
    "- Zero-config `route-slug` support",
  ].join("\n");

  const extractedMd = extractText(markdownSource, "src/content/blog/post.md");
  assert.doesNotMatch(extractedMd, /editorial note/);
  assert.match(extractedMd, /\bAstro-star\b/);
  assert.match(extractedMd, /\bUTF-8\b/);
  assert.match(extractedMd, /\bSSR-ready\b/);
  assert.match(extractedMd, /\bclient-side\b/);
  assert.match(extractedMd, /\broute-slug\b/);

  const fallback = fallbackText(markdownSource);
  assert.doesNotMatch(fallback, /editorial note/);
  assert.match(fallback, /\bAstro-star\b/);
  assert.match(fallback, /\bUTF-8\b/);
  assert.match(fallback, /\bclient-side\b/);
});

test("trimToByteLimit and splitByByteLimit preserve multibyte CJK and emoji within UTF-8 byte limits", () => {
  const sample = "Astro-star 中文索引 🚀✨ 性能测试 UTF-8 🥺 数据分块";

  for (const limit of [8, 13, 19, 24, 31]) {
    const trimmed = trimToByteLimit(sample, limit);
    assert.ok(
      Buffer.byteLength(trimmed, "utf8") <= limit,
      `Expected trimmed byte length <= ${limit}, got ${Buffer.byteLength(trimmed, "utf8")}`,
    );
    assert.equal(trimmed.includes("\uFFFD"), false);
  }

  const chunks = splitByByteLimit(sample, 16);
  assert.ok(chunks.length >= 3);
  for (const chunk of chunks) {
    const bytes = Buffer.byteLength(chunk, "utf8");
    assert.ok(
      bytes > 0 && bytes <= 16,
      `Expected chunk byte length in 1..16, got ${bytes} for "${chunk}"`,
    );
    assert.equal(chunk.includes("\uFFFD"), false);
  }
  assert.match(chunks.join(" "), /Astro-star/);
  assert.match(chunks.join(""), /中文索引/);
  assert.match(chunks.join(""), /🚀✨/);
  assert.match(chunks.join(""), /🥺/);
});

test("syncSignatureAsset removes stale signature.svg when signatureSvg is cleared or invalid", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "astro-star-signature-test-"));
  const outFile = join(tempDir, "public", "signature.svg");

  try {
    const validSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>';
    const generated = syncSignatureAsset(validSvg, outFile);
    assert.equal(generated.status, "generated");
    assert.equal(existsSync(outFile), true);

    const upToDate = syncSignatureAsset(validSvg, outFile);
    assert.equal(upToDate.status, "up-to-date");
    assert.equal(existsSync(outFile), true);

    const cleared = syncSignatureAsset("   ", outFile);
    assert.equal(cleared.status, "empty");
    assert.equal(cleared.removed, true);
    assert.equal(existsSync(outFile), false);

    syncSignatureAsset(validSvg, outFile);
    assert.equal(existsSync(outFile), true);

    const invalid = syncSignatureAsset("<div>not valid svg</div>", outFile);
    assert.equal(invalid.status, "invalid");
    assert.equal(invalid.removed, true);
    assert.match(invalid.message, /not valid <svg> markup/);
    assert.equal(existsSync(outFile), false);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("batch git timestamp parser tracks renames and Algolia sync reuses manifest timestamps", () => {
  const sampleGitLog = [
    "COMMIT:2026-11-10T12:00:00+08:00",
    "M\tsrc/content/blog/astro-star-perf.mdx",
    "COMMIT:2026-10-01T09:30:00+08:00",
    "R095\tsrc/content/blog/draft-perf.md\tsrc/content/blog/astro-star-perf.mdx",
    "COMMIT:2026-09-15T08:00:00+08:00",
    "A\tsrc/content/blog/draft-perf.md",
  ].join("\n");

  const parsed = parseBatchGitLogTimestamps(sampleGitLog, [
    "src/content/blog/astro-star-perf.mdx",
  ]);
  assert.deepEqual(parsed.get("src/content/blog/astro-star-perf.mdx"), {
    updatedAt: "2026-11-10T12:00:00+08:00",
    createdAt: "2026-09-15T08:00:00+08:00",
  });

  const tempDir = mkdtempSync(join(tmpdir(), "astro-star-git-ts-test-"));
  try {
    const contentDir = join(tempDir, "src", "content", "blog");
    mkdirSync(contentDir, { recursive: true });
    const untrackedFile = join(contentDir, "untracked.md");
    writeFileSync(untrackedFile, "# Untracked\n", "utf8");

    const fallbackTimestamps = collectGitTimestamps(
      tempDir,
      join(tempDir, "src", "content"),
    );
    const untrackedEntry = fallbackTimestamps["src/content/blog/untracked.md"];
    assert.ok(untrackedEntry?.createdAt);
    assert.ok(untrackedEntry?.updatedAt);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  const targetPath = join(
    process.cwd(),
    "src/content/blog/template/welcome-to-astro-star.mdx",
  );
  const manifestOverride = {
    "src/content/blog/template/welcome-to-astro-star.mdx": {
      createdAt: "2026-01-02T03:04:05+08:00",
      updatedAt: "2026-02-03T04:05:06+08:00",
    },
  };
  const resolved = getGitTimestamps(targetPath, manifestOverride);
  assert.equal(
    resolved.createdAt?.toISOString(),
    new Date("2026-01-02T03:04:05+08:00").toISOString(),
  );
  assert.equal(
    resolved.updatedAt?.toISOString(),
    new Date("2026-02-03T04:05:06+08:00").toISOString(),
  );
});

test("built 404 and archive pages exclude Waline and links CSS while target pages retain their styles", () => {
  const notFoundCss = collectPageCss("404.html");
  assert.match(notFoundCss, /\.not-found-page\b/);
  assert.doesNotMatch(notFoundCss, /\.wl-content\b/);
  assert.doesNotMatch(notFoundCss, /\.article-comments-thread\b/);
  assert.doesNotMatch(notFoundCss, /\.friend-feed\b/);
  assert.doesNotMatch(notFoundCss, /\.lost-links-list\b/);
  assert.doesNotMatch(notFoundCss, /\.moment-gallery\b/);

  const blogArchiveCss = collectPageCss(join("blog", "index.html"));
  assert.doesNotMatch(blogArchiveCss, /\.wl-content\b/);
  assert.doesNotMatch(blogArchiveCss, /\.article-comments-thread\b/);
  assert.doesNotMatch(blogArchiveCss, /\.friend-feed\b/);
  assert.doesNotMatch(blogArchiveCss, /\.lost-links-list\b/);
  assert.doesNotMatch(blogArchiveCss, /\.not-found-page\b/);
  assert.doesNotMatch(blogArchiveCss, /\.moment-gallery\b/);

  const momentPageCss = readdirSync(join(BUILD_CLIENT_ROOT, "_astro"))
    .filter((name) => name.endsWith(".css"))
    .map((name) =>
      readFileSync(join(BUILD_CLIENT_ROOT, "_astro", name), "utf8"),
    )
    .find((css) => /\.moment-gallery\b/.test(css));
  assert.ok(momentPageCss, "Expected standalone Moment CSS bundle in _astro/");
  assert.match(momentPageCss, /\.moment-lightbox\b/);
  assert.match(momentPageCss, /\.moment-studio-dialog\b/);
  assert.doesNotMatch(momentPageCss, /\.wl-content\b/);
  assert.doesNotMatch(momentPageCss, /\.friend-feed\b/);
  assert.doesNotMatch(momentPageCss, /\.not-found-page\b/);

  const linksPageCss = collectPageCss(join("links", "index.html"));
  assert.match(linksPageCss, /\.wl-content\b/);
  assert.match(linksPageCss, /\.article-comments-thread\b/);
  assert.match(linksPageCss, /\.friend-feed\b/);
  assert.match(linksPageCss, /\.lost-links-list\b/);
  assert.doesNotMatch(linksPageCss, /\.not-found-page\b/);
  assert.doesNotMatch(linksPageCss, /\.moment-gallery\b/);

  const articlePageCss = collectPageCss(
    join("blog", "welcome-to-astro-star", "index.html"),
  );
  assert.match(articlePageCss, /\.wl-content\b/);
  assert.match(articlePageCss, /\.article-comments-thread\b/);
  assert.doesNotMatch(articlePageCss, /\.friend-feed\b/);
  assert.doesNotMatch(articlePageCss, /\.lost-links-list\b/);
  assert.doesNotMatch(articlePageCss, /\.not-found-page\b/);
  assert.doesNotMatch(articlePageCss, /\.moment-gallery\b/);
});
