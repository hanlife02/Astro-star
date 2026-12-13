import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  auditAssets,
  extractFigureReferencesFromSource,
  main as runAssetAudit,
} from "./audit-assets.ts";
import {
  auditContentSource,
  isValidDate,
  main as runContentAudit,
  parseFrontmatter,
} from "./audit-content.ts";
import { resolveStatTimestamps } from "./generate-git-timestamps.ts";

function withTempDir(t: test.TestContext, prefix = "astro-star-audit-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function captureExitCode<T>(callback: () => T): {
  exitCode: number;
  result: T;
} {
  const previous = process.exitCode;
  process.exitCode = 0;
  try {
    const result = callback();
    return {
      exitCode: typeof process.exitCode === "number" ? process.exitCode : 0,
      result,
    };
  } finally {
    process.exitCode = previous ?? 0;
  }
}

test("audit-content parses multiline YAML scalars, leading BOM, and inline comments", () => {
  const source = `\uFEFF---
title: "YAML Parsing" # inline title comment
description: >-
  First line of folded summary
  and second line.
createdAt: 2026-03-15 # inline date comment
---
Body`;

  const frontmatter = parseFrontmatter(source);
  assert.equal(frontmatter.title, "YAML Parsing");
  assert.equal(
    frontmatter.description,
    "First line of folded summary and second line.",
  );
  assert.equal(frontmatter.createdAt, "2026-03-15");
  assert.deepEqual(auditContentSource("blog", source), []);

  const emptyWithInlineComment = `---
title: "" # empty title must still fail
description: >-
---
Body`;
  assert.deepEqual(auditContentSource("blog", emptyWithInlineComment), [
    "missing title",
    "missing description",
  ]);
});

test("audit-content skips required fields for published: false drafts while still validating dates", () => {
  const validDraft = `---
published: false # draft post without title or description
createdAt: 2026-04-01
---
Draft body`;
  assert.deepEqual(auditContentSource("blog", validDraft), []);
  assert.deepEqual(auditContentSource("project", validDraft), []);

  const draftWithInvalidDate = `---
published: false
createdAt: "not-a-real-date"
updatedAt: "2026-02-30"
---
Draft body`;
  assert.deepEqual(auditContentSource("blog", draftWithInvalidDate), [
    "invalid createdAt: not-a-real-date",
    "invalid updatedAt: 2026-02-30",
  ]);
});

test("audit-content validates page collection and YAML Date instances", () => {
  assert.equal(isValidDate(new Date("2026-05-01T00:00:00Z")), true);
  assert.equal(isValidDate(new Date("invalid")), false);

  const validTimestampTag = `---
title: "About"
background: code-rain # allowed background
createdAt: !!timestamp 2026-05-01
---
About page`;
  assert.deepEqual(auditContentSource("page", validTimestampTag), []);

  const invalidPage = `---
background: nebula
---
Broken page`;
  assert.deepEqual(auditContentSource("page", invalidPage), [
    "missing title",
    "invalid background: nebula",
  ]);
});

test("audit-content validates moment required fields, image paths, aspect, and takenAt", () => {
  const validLocalMoment = `---
title: "Starlight"
image: ./images/01-starlight.webp
takenAt: "2026-03-18"
aspect: wide
---
`;
  assert.deepEqual(auditContentSource("moment", validLocalMoment), []);

  const validRemoteMoment = `---
title: "Remote Frame"
image: "https://cdn.example.com/moments/02.webp"
---
`;
  assert.deepEqual(auditContentSource("moment", validRemoteMoment), []);

  const invalidMoment = `---
title: "Broken Frame"
image: "//evil.example.com/photo.webp"
aspect: panoramic
latitude: 120
longitude: -200
takenAt: "2026-02-30"
---
`;
  assert.deepEqual(auditContentSource("moment", invalidMoment), [
    "invalid image: //evil.example.com/photo.webp",
    "invalid aspect: panoramic",
    "invalid latitude: 120",
    "invalid longitude: -200",
    "invalid takenAt: 2026-02-30",
  ]);

  const missingMomentFields = `---
caption: "No title or image"
---
`;
  assert.deepEqual(auditContentSource("moment", missingMomentFields), [
    "missing title",
    "missing image",
  ]);
});

test("audit-content sets process.exitCode = 1 when violations exist and leaves exitCode 0 when clean", (t) => {
  const cleanRoot = withTempDir(t, "astro-star-content-clean-");
  mkdirSync(join(cleanRoot, "src", "content", "blog"), { recursive: true });
  mkdirSync(join(cleanRoot, "src", "content", "page"), { recursive: true });
  writeFileSync(
    join(cleanRoot, "src", "content", "blog", "ok.md"),
    `---\ntitle: Valid\ndescription: >-
  Multiline summary.\n---\nHello`,
  );
  writeFileSync(
    join(cleanRoot, "src", "content", "page", "about.mdx"),
    `---\ntitle: About\nbackground: constellation\n---\nHello`,
  );

  const cleanLogs: string[] = [];
  const cleanRun = captureExitCode(() =>
    runContentAudit({ rootDir: cleanRoot, log: (msg) => cleanLogs.push(msg) }),
  );
  assert.equal(cleanRun.exitCode, 0);
  assert.equal(cleanRun.result.length, 0);

  writeFileSync(
    join(cleanRoot, "src", "content", "blog", "broken.md"),
    `---\ntitle: Missing Description\ncreatedAt: invalid-date\n---\nBroken`,
  );

  const failingLogs: string[] = [];
  const failingRun = captureExitCode(() =>
    runContentAudit({
      rootDir: cleanRoot,
      log: (msg) => failingLogs.push(msg),
    }),
  );
  assert.equal(failingRun.exitCode, 1);
  assert.equal(failingRun.result.length, 1);
  assert.deepEqual(failingRun.result[0]?.issues, [
    "missing description",
    "invalid createdAt: invalid-date",
  ]);
});

test("audit-assets detects broken /figures/ references while ignoring Markdown code examples and external URLs", (t) => {
  const mdxWithCodeSamples = `---
title: "Media Demo"
# image: "/figures/commented.webp"
image: "/figures/real-cover.webp"
---

Inline example \`/figures/inline-sample.png\` and external https://example.com/figures/remote.png.

\`\`\`md
:video[Demo](/videos/demo.mp4){poster="/figures/code-fence-sample.webp"}
\`\`\`

![Broken diagram](/figures/missing-diagram.png)
`;

  assert.deepEqual(
    extractFigureReferencesFromSource(mdxWithCodeSamples, "post.mdx"),
    ["public/figures/real-cover.webp", "public/figures/missing-diagram.png"],
  );

  const rootDir = withTempDir(t, "astro-star-assets-refs-");
  mkdirSync(join(rootDir, "public", "figures"), { recursive: true });
  mkdirSync(join(rootDir, "src", "content", "blog"), { recursive: true });
  writeFileSync(
    join(rootDir, "public", "figures", "real-cover.webp"),
    Buffer.alloc(128),
  );
  writeFileSync(
    join(rootDir, "src", "content", "blog", "post.mdx"),
    mdxWithCodeSamples,
  );

  const logs: string[] = [];
  const failingRun = captureExitCode(() =>
    runAssetAudit({ rootDir, log: (msg) => logs.push(msg) }),
  );
  assert.equal(failingRun.exitCode, 1);
  assert.deepEqual(failingRun.result.missingFigureReferences, [
    {
      path: "public/figures/missing-diagram.png",
      sources: ["src/content/blog/post.mdx"],
    },
  ]);
});

test("audit-assets enforces figure and content image size thresholds with non-zero exitCode", (t) => {
  const rootDir = withTempDir(t, "astro-star-assets-size-");
  mkdirSync(join(rootDir, "public", "figures"), { recursive: true });
  mkdirSync(join(rootDir, "src", "content", "blog", "images"), {
    recursive: true,
  });
  mkdirSync(join(rootDir, "src", "config"), { recursive: true });

  writeFileSync(
    join(rootDir, "public", "figures", "avatar.webp"),
    Buffer.alloc(2048),
  );
  writeFileSync(
    join(rootDir, "src", "content", "blog", "images", "photo.png"),
    Buffer.alloc(4096),
  );
  writeFileSync(
    join(rootDir, "src", "config", "links.ts"),
    `export const avatar = "/figures/avatar.webp";\n`,
  );

  const passingRun = captureExitCode(() =>
    runAssetAudit({
      rootDir,
      largeAssetLimitBytes: 4096,
      contentImageLimitBytes: 8192,
      log: () => {},
    }),
  );
  assert.equal(passingRun.exitCode, 0);
  assert.equal(passingRun.result.hasViolations, false);

  const oversizedFigure = auditAssets({
    rootDir,
    largeAssetLimitBytes: 1024,
    contentImageLimitBytes: 8192,
  });
  assert.equal(oversizedFigure.largeAssets.length, 1);
  assert.equal(oversizedFigure.hasViolations, true);

  const oversizedContent = captureExitCode(() =>
    runAssetAudit({
      rootDir,
      largeAssetLimitBytes: 4096,
      contentImageLimitBytes: 2048,
      log: () => {},
    }),
  );
  assert.equal(oversizedContent.exitCode, 1);
  assert.equal(oversizedContent.result.oversizedContentImages.length, 1);
});

test("generate-git-timestamps falls back to mtime when birthtimeMs is 0", () => {
  const mtime = new Date("2026-06-15T08:00:00Z");
  const epoch = new Date(0);
  const linuxFallback = resolveStatTimestamps({
    birthtime: epoch,
    birthtimeMs: 0,
    mtime,
  });
  assert.equal(linuxFallback.createdAt, linuxFallback.updatedAt);
  assert.doesNotMatch(linuxFallback.createdAt ?? "", /^1970-01-01/);

  const birthtime = new Date("2026-01-10T08:00:00Z");
  const withBirthtime = resolveStatTimestamps({
    birthtime,
    birthtimeMs: birthtime.getTime(),
    mtime,
  });
  assert.notEqual(withBirthtime.createdAt, withBirthtime.updatedAt);
  assert.match(withBirthtime.createdAt ?? "", /^2026-01-10T16:00:00\+08:00$/);
});

test("all test files in scripts/ are wired into package.json verify/test and CI check.yml", async () => {
  const repoRoot = new URL("../", import.meta.url);
  const [pkgRaw, checkWorkflow] = await Promise.all([
    readFile(new URL("package.json", repoRoot), "utf8"),
    readFile(new URL(".github/workflows/check.yml", repoRoot), "utf8"),
  ]);
  const pkg = JSON.parse(pkgRaw) as { scripts: Record<string, string> };

  const testFilesOnDisk = readdirSync(new URL("scripts", repoRoot))
    .filter((name) => /\.test\.(?:ts|mjs|js)$/.test(name))
    .map((name) => `scripts/${name}`)
    .sort();

  const subTestScripts = Object.entries(pkg.scripts).filter(([name]) =>
    name.startsWith("test:"),
  );
  const allWiredCommands = subTestScripts.map(([, cmd]) => cmd).join(" ");

  for (const testFile of testFilesOnDisk) {
    assert.ok(
      allWiredCommands.includes(testFile),
      `expected ${testFile} to be wired into a package.json test:* script`,
    );
  }

  for (const [scriptName] of subTestScripts) {
    assert.ok(
      pkg.scripts.test?.includes(`pnpm ${scriptName}`),
      `expected package.json "test" to run ${scriptName}`,
    );
  }

  assert.match(pkg.scripts.verify ?? "", /\bpnpm test\b/);
  assert.match(checkWorkflow, /^\s+fetch-depth:\s*0$/m);
  assert.match(checkWorkflow, /^\s+run:\s*pnpm test$/m);
});
