import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));

function readJson(relativePath) {
  return JSON.parse(readFileSync(join(repositoryRoot, relativePath), "utf8"));
}

function collectMjsFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectMjsFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".mjs")) {
      files.push(fullPath);
    }
  }
  return files;
}

function getPackageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function parsePackageManager(value) {
  const match = /^([a-z]+)@(\d+)\.(\d+)\.(\d+)/.exec(String(value ?? ""));
  assert.ok(match, `expected valid packageManager field, got: ${value}`);
  return { name: match[1], major: Number(match[2]) };
}

test("unused packages and broken migrate:content script stay removed", () => {
  const pkg = readJson("package.json");
  const workspaceSource = readFileSync(
    join(repositoryRoot, "pnpm-workspace.yaml"),
    "utf8",
  );
  const removedPackages = [
    "better-sqlite3",
    "bson",
    "astro-auto-import",
    "astro-loader-bluesky-posts",
    "astro-loader-github-prs",
    "astro-robots-txt",
    "@types/nodemailer",
  ];

  for (const name of removedPackages) {
    assert.equal(
      pkg.dependencies?.[name],
      undefined,
      `${name} must not appear in dependencies`,
    );
    assert.equal(
      pkg.devDependencies?.[name],
      undefined,
      `${name} must not appear in devDependencies`,
    );
  }

  assert.doesNotMatch(workspaceSource, /\bbetter-sqlite3\b/);
  assert.equal(pkg.scripts?.["migrate:content"], undefined);
});

test("build-only packages and explicit type packages live in devDependencies", () => {
  const pkg = readJson("package.json");
  const devOnlyPackages = [
    "@astrojs/check",
    "@astrojs/markdown-remark",
    "@astrojs/mdx",
    "@astrojs/sitemap",
    "@types/node",
    "@waline/api",
    "@waline/client",
    "katex",
    "rehype-katex",
    "remark-directive",
    "remark-math",
    "remark-mdx",
    "remark-parse",
    "typescript",
    "unified",
  ];

  for (const name of devOnlyPackages) {
    assert.equal(
      pkg.dependencies?.[name],
      undefined,
      `${name} must not be installed in production dependencies`,
    );
    assert.equal(
      typeof pkg.devDependencies?.[name],
      "string",
      `${name} must be declared in devDependencies`,
    );
  }
});

test("every external bare-specifier import in dist/server is declared in dependencies", () => {
  const pkg = readJson("package.json");
  const prodDependencies = new Set(Object.keys(pkg.dependencies ?? {}));
  const distServerDir = join(repositoryRoot, "dist", "server");

  assert.equal(
    existsSync(distServerDir),
    true,
    "expected dist/server to exist (run `pnpm build` first)",
  );

  const runtimeFiles = [
    ...collectMjsFiles(distServerDir),
    join(repositoryRoot, "server-start.mjs"),
    join(repositoryRoot, "subscriptions-env.mjs"),
    join(repositoryRoot, "register-telegram-webhook.mjs"),
  ];
  const staticImportRe =
    /(?:^|[;\n])\s*(?:import|export)\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicImportRe = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

  const missing = [];
  for (const filePath of runtimeFiles) {
    const stripped = readFileSync(filePath, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

    for (const pattern of [staticImportRe, dynamicImportRe]) {
      for (const match of stripped.matchAll(pattern)) {
        const specifier = match[1];
        if (
          specifier.startsWith(".") ||
          specifier.startsWith("/") ||
          specifier.startsWith("file:") ||
          isBuiltin(specifier)
        ) {
          continue;
        }
        const packageName = getPackageName(specifier);
        if (!prodDependencies.has(packageName)) {
          missing.push(`${packageName} (imported by ${filePath})`);
        }
      }
    }
  }

  assert.deepEqual(missing, []);
});

test("docs workspace aligns with root toolchain and is excluded from root tsconfig", () => {
  const rootPkg = readJson("package.json");
  const docsPkg = readJson("docs/package.json");
  const rootTsconfig = readJson("tsconfig.json");
  const rootNvmrc = readFileSync(join(repositoryRoot, ".nvmrc"), "utf8").trim();
  const docsNvmrc = readFileSync(
    join(repositoryRoot, "docs", ".nvmrc"),
    "utf8",
  ).trim();

  const rootPm = parsePackageManager(rootPkg.packageManager);
  const docsPm = parsePackageManager(docsPkg.packageManager);
  assert.equal(docsPm.name, rootPm.name);
  assert.equal(docsPm.major, rootPm.major);
  assert.equal(docsNvmrc, rootNvmrc);
  assert.equal(docsPkg.dependencies?.["markdown-it-mathjax3"], undefined);
  assert.equal(
    typeof docsPkg.devDependencies?.["markdown-it-mathjax3"],
    "string",
  );
  assert.equal(
    Array.isArray(rootTsconfig.exclude) &&
      rootTsconfig.exclude.includes("docs"),
    true,
    'expected root tsconfig.json exclude array to include "docs"',
  );
});

test("CI dependency audit gate targets prod high+ while weekly workflow covers full moderate audit", () => {
  const pkg = readJson("package.json");
  const securityAuditWorkflow = readFileSync(
    join(repositoryRoot, ".github/workflows/security-audit.yml"),
    "utf8",
  );
  const dependabotConfig = readFileSync(
    join(repositoryRoot, ".github/dependabot.yml"),
    "utf8",
  );

  assert.match(pkg.scripts?.["audit:deps"] ?? "", /--prod\b/);
  assert.match(pkg.scripts?.["audit:deps"] ?? "", /--audit-level high\b/);
  assert.match(
    pkg.scripts?.["audit:deps:all"] ?? "",
    /--audit-level moderate\b/,
  );
  assert.doesNotMatch(pkg.scripts?.["audit:deps:all"] ?? "", /--prod\b/);

  assert.match(securityAuditWorkflow, /\bschedule:/);
  assert.match(securityAuditWorkflow, /\bpnpm run audit:deps:all\b/);
  assert.doesNotMatch(securityAuditWorkflow, /^\s*(?:push|pull_request):/m);

  assert.match(dependabotConfig, /package-ecosystem:\s*"npm"/);
  assert.match(dependabotConfig, /directory:\s*"\/"/);
  assert.match(dependabotConfig, /directory:\s*"\/docs"/);
  assert.match(dependabotConfig, /package-ecosystem:\s*"github-actions"/);
});
