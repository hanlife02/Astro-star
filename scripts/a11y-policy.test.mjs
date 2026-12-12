import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { parse } from "parse5";
import {
  cleanupHomeShellContentImageLightbox,
  initHomeShellContentImageLightbox,
} from "../src/scripts/home-shell-content-image-lightbox.ts";

const buildRoot = join(process.cwd(), "dist", "client");
const hasBuildOutput = existsSync(join(buildRoot, "index.html"));

const readSource = (relativePath) =>
  readFile(new URL(`../${relativePath}`, import.meta.url), "utf8");

function attribute(node, name) {
  return node.attrs?.find((item) => item.name === name)?.value;
}

function hasClass(node, name) {
  return attribute(node, "class")?.split(/\s+/).includes(name) ?? false;
}

function findAll(node, predicate, matches = []) {
  if (predicate(node)) matches.push(node);
  for (const child of node.childNodes ?? []) {
    findAll(child, predicate, matches);
  }
  return matches;
}

function readBuiltPage(routePath = "") {
  const htmlPath = routePath.endsWith(".html")
    ? join(buildRoot, routePath)
    : join(buildRoot, routePath, "index.html");
  assert.equal(existsSync(htmlPath), true, `missing built page: ${htmlPath}`);
  return parse(readFileSync(htmlPath, "utf8"));
}

function listBuiltHtmlFiles(dir = buildRoot) {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listBuiltHtmlFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".html")) {
      files.push(fullPath);
    }
  }
  return files;
}

test("ArchiveActivityHeatmap uses button disclosure and group role instead of tooltip-wrapped links", async () => {
  const heatmapAstro = await readSource(
    "src/components/content/ArchiveActivityHeatmap.astro",
  );
  const heatmapCss = await readSource(
    "src/style/components/content/archive-activity-heatmap.css",
  );

  assert.doesNotMatch(heatmapAstro, /role="tooltip"/);
  assert.match(
    heatmapAstro,
    /class="archive-activity-tooltip"\s+role="group"\s+aria-label=/,
  );
  assert.match(
    heatmapAstro,
    /<button[\s\S]*?type="button"[\s\S]*?class="archive-activity-trigger"[\s\S]*?aria-expanded="false"[\s\S]*?aria-controls=\{tooltipId\}/,
  );
  assert.doesNotMatch(
    heatmapAstro,
    /class="archive-activity-timeline-month"[\s\S]*?tabindex=/,
  );

  // Passive :focus-within on the month wrapper must not force-open hidden links into Tab order.
  assert.doesNotMatch(
    heatmapCss,
    /\.archive-activity-timeline-month:focus-within\s+\.archive-activity-tooltip/,
  );
  assert.doesNotMatch(
    heatmapCss,
    /\.archive-activity-timeline-bucket:focus-within\s+\.archive-activity-tooltip/,
  );
  assert.match(
    heatmapCss,
    /\.archive-activity-trigger:focus-visible\s*\{[^}]*outline:\s*2px solid/,
  );
  assert.match(
    heatmapCss,
    /\.archive-activity-tooltip-link:focus-visible\s*\{[^}]*outline:\s*2px solid/,
  );
});

test("search mount container never traps focusable controls inside aria-hidden='true'", async () => {
  const frameSource = await readSource(
    "src/components/layout/HomeShellFrame.astro",
  );
  const searchScriptSource = await readSource(
    "src/scripts/home-shell-search.ts",
  );

  const searchContainerMatch = frameSource.match(
    /<div\b[^>]*\bid="home-shell-search"[^>]*\/>/,
  );
  assert.ok(searchContainerMatch, "expected #home-shell-search container");
  assert.doesNotMatch(searchContainerMatch[0], /aria-hidden=/);
  assert.match(
    searchScriptSource,
    /container\.removeAttribute\("aria-hidden"\)/,
  );
  assert.match(searchScriptSource, /button\.tabIndex\s*=\s*-1/);
});

test("content image lightbox dialog exposes an accessible aria-label", async (t) => {
  const lightboxSource = await readSource(
    "src/scripts/home-shell-content-image-lightbox.ts",
  );
  assert.match(
    lightboxSource,
    /lightbox\.setAttribute\("aria-label",\s*"Image preview"\)/,
  );

  class FakeElement extends EventTarget {
    attrs = new Map();
    children = [];
    className = "";
    dataset = {};
    decoding = "";
    hidden = false;
    id = "";
    parentElement = null;
    src = "";
    currentSrc = "";
    alt = "";
    textContent = "";
    type = "";

    constructor(tagName) {
      super();
      this.tagName = tagName.toUpperCase();
    }

    setAttribute(name, value) {
      this.attrs.set(name, String(value));
    }

    getAttribute(name) {
      return this.attrs.get(name) ?? null;
    }

    removeAttribute(name) {
      this.attrs.delete(name);
      if (name === "src") this.src = "";
    }

    append(...nodes) {
      for (const node of nodes) {
        node.parentElement = this;
        this.children.push(node);
      }
    }

    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter(
        (child) => child !== this,
      );
      this.parentElement = null;
    }

    focus() {}

    closest(selector) {
      if (
        selector === ".content-image-figure img" &&
        this.tagName === "IMG" &&
        this.parentElement?.className === "content-image-figure"
      ) {
        return this;
      }
      if (
        selector === ".content-image-figure" &&
        this.parentElement?.className === "content-image-figure"
      ) {
        return this.parentElement;
      }
      return null;
    }

    querySelector(selector) {
      const matchClass = selector.startsWith(".") ? selector.slice(1) : null;
      for (const child of this.children) {
        if (matchClass && child.className === matchClass) return child;
        const nested = child.querySelector?.(selector);
        if (nested) return nested;
      }
      return null;
    }
  }

  class FakeImageElement extends FakeElement {
    constructor() {
      super("img");
    }
  }

  class FakeButtonElement extends FakeElement {
    constructor() {
      super("button");
    }
  }

  const figure = new FakeElement("figure");
  figure.className = "content-image-figure";
  const articleImg = new FakeImageElement();
  articleImg.src = "https://example.com/diagram.webp";
  articleImg.alt = "Architecture diagram";
  figure.append(articleImg);

  const body = new FakeElement("body");
  body.append(figure);
  const classSet = new Set();
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    body,
    documentElement: {
      classList: {
        add: (cls) => classSet.add(cls),
        remove: (cls) => classSet.delete(cls),
      },
    },
    createElement(tag) {
      if (tag === "img") return new FakeImageElement();
      if (tag === "button") return new FakeButtonElement();
      return new FakeElement(tag);
    },
    getElementById(id) {
      return body.children.find((child) => child.id === id) ?? null;
    },
    querySelector(selector) {
      if (selector === ".content-image-figure img") return articleImg;
      return null;
    },
  });
  const win = Object.assign(new EventTarget(), {
    clearTimeout: () => {},
    setTimeout: () => 0,
  });

  const replacements = {
    Element: FakeElement,
    HTMLButtonElement: FakeButtonElement,
    HTMLElement: FakeElement,
    HTMLImageElement: FakeImageElement,
    document: doc,
    window: win,
  };
  const originals = new Map();
  for (const [key, value] of Object.entries(replacements)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  t.after(() => {
    cleanupHomeShellContentImageLightbox();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  initHomeShellContentImageLightbox();
  const clickEvent = new Event("click", { bubbles: true, cancelable: true });
  Object.defineProperty(clickEvent, "target", { value: articleImg });
  doc.dispatchEvent(clickEvent);

  const lightbox = doc.getElementById("content-image-lightbox");
  assert.ok(lightbox, "expected lightbox element to be created");
  assert.equal(lightbox.getAttribute("role"), "dialog");
  assert.equal(lightbox.getAttribute("aria-modal"), "true");
  assert.equal(lightbox.getAttribute("aria-label"), "Image preview");
});

test("TOC, archive, signature, and mobile nav links preserve visible :focus-visible rings", async () => {
  const tocCss = await readSource("src/style/components/content/toc-panel.css");
  const archiveCss = await readSource(
    "src/style/components/content/section-archive-page.css",
  );
  const signatureCss = await readSource(
    "src/style/components/home/signature.css",
  );
  const homeLayoutCss = await readSource("src/style/layouts/home-layout.css");

  const tocFocusRule = tocCss.match(
    /\.content-toc-link:focus-visible\s*\{([^}]+)\}/,
  )?.[1];
  assert.ok(tocFocusRule, "missing .content-toc-link:focus-visible rule");
  assert.doesNotMatch(tocFocusRule, /outline:\s*none/);
  assert.match(tocFocusRule, /outline:\s*2px solid currentColor/);

  const tocActiveRule = tocCss.match(
    /\.content-toc-link\.is-active\s*\{([^}]+)\}/,
  )?.[1];
  assert.ok(tocActiveRule, "missing .content-toc-link.is-active rule");
  assert.doesNotMatch(
    tocActiveRule,
    /outline\s*:/,
    ".is-active must not override .content-toc-link:focus-visible outline",
  );

  const archiveFocusRule = archiveCss.match(
    /:is\(\.archive-item-link,\s*\.collection-archive-link\):focus-visible\s*\{([^}]+)\}/,
  )?.[1];
  assert.ok(archiveFocusRule, "missing archive link :focus-visible rule");
  assert.doesNotMatch(archiveFocusRule, /outline:\s*none/);
  assert.match(archiveFocusRule, /outline:\s*2px solid currentColor/);

  const signatureFocusRule = signatureCss.match(
    /\.signature-wrap:focus-visible\s*\{([^}]+)\}/,
  )?.[1];
  assert.ok(signatureFocusRule, "missing .signature-wrap:focus-visible rule");
  assert.doesNotMatch(signatureFocusRule, /outline:\s*none/);
  assert.match(signatureFocusRule, /outline:\s*2px solid currentColor/);

  const mobileNavFocusRule = homeLayoutCss.match(
    /\.mobile-nav-drawer\s+\.signature-collapse-links\s+a:focus-visible\s*\{([^}]+)\}/,
  )?.[1];
  assert.ok(
    mobileNavFocusRule,
    "missing mobile nav drawer link :focus-visible outline rule",
  );
  assert.doesNotMatch(mobileNavFocusRule, /outline:\s*none/);
  assert.match(mobileNavFocusRule, /outline:\s*2px solid currentColor/);
});

test("desktop and mobile navigation normalize trailing slashes and guard root '/' active matching", async () => {
  const frameSource = await readSource(
    "src/components/layout/HomeShellFrame.astro",
  );

  assert.match(frameSource, /const normalizeNavPath = \(path: string\) =>/);
  assert.match(
    frameSource,
    /normalizedHref === "\/"\s*\?\s*normalizedPathname === "\/"\s*:\s*normalizedPathname\.startsWith\(normalizedHref\)/,
  );

  const ariaCurrentMatches =
    frameSource.match(
      /aria-current=\{item\.isCurrentPage \? "page" : undefined\}/g,
    ) ?? [];
  const dataActiveMatches =
    frameSource.match(
      /data-active=\{item\.isActiveSection \? "true" : undefined\}/g,
    ) ?? [];
  assert.equal(
    ariaCurrentMatches.length,
    2,
    "both desktop and mobile nav links must set aria-current",
  );
  assert.equal(
    dataActiveMatches.length,
    2,
    "both desktop and mobile nav links must set data-active",
  );
});

test(
  "built HTML output satisfies heatmap, nav aria-current, roleless div aria-label, <time datetime>, and og:locale invariants",
  { skip: !hasBuildOutput },
  () => {
    const homepage = readBuiltPage();

    // 1. Built homepage heatmap never wraps links in role="tooltip" and only exposes triggers for non-empty months.
    const tooltips = findAll(
      homepage,
      (node) => attribute(node, "role") === "tooltip",
    );
    for (const tooltip of tooltips) {
      assert.equal(
        findAll(tooltip, (node) => node.tagName === "a").length,
        0,
        "role='tooltip' must not contain interactive <a> links",
      );
    }

    const months = findAll(homepage, (node) =>
      hasClass(node, "archive-activity-timeline-month"),
    );
    assert.equal(months.length, 18);
    for (const month of months) {
      assert.equal(attribute(month, "tabindex"), undefined);
      assert.equal(attribute(month, "aria-label"), undefined);
      const triggers = findAll(month, (node) =>
        hasClass(node, "archive-activity-trigger"),
      );
      const groups = findAll(month, (node) =>
        hasClass(node, "archive-activity-tooltip"),
      );
      assert.equal(triggers.length, groups.length);
      if (groups.length > 0) {
        assert.equal(triggers[0].tagName, "button");
        assert.equal(attribute(groups[0], "role"), "group");
        assert.ok(attribute(groups[0], "aria-label"));
      }
    }

    // 2. Desktop and mobile nav links agree on aria-current and data-active across root, section, and article pages.
    const blogIndex = readBuiltPage("blog");
    for (const navSelector of ["top-nav-links", "signature-collapse-links"]) {
      const [homeNav] = findAll(homepage, (node) =>
        hasClass(node, navSelector),
      );
      assert.equal(
        findAll(
          homeNav,
          (node) =>
            node.tagName === "a" &&
            (attribute(node, "aria-current") === "page" ||
              attribute(node, "data-active") === "true"),
        ).length,
        0,
      );

      const [blogNav] = findAll(blogIndex, (node) =>
        hasClass(node, navSelector),
      );
      const [blogLink] = findAll(
        blogNav,
        (node) => node.tagName === "a" && attribute(node, "href") === "/blog/",
      );
      assert.equal(attribute(blogLink, "aria-current"), "page");
      assert.equal(attribute(blogLink, "data-active"), "true");
    }

    const firstBlogHref = attribute(
      findAll(blogIndex, (node) =>
        hasClass(node, "collection-archive-link"),
      )[0],
      "href",
    );
    if (firstBlogHref) {
      const articleDoc = readBuiltPage(firstBlogHref.replace(/^\/+|\/+$/g, ""));
      for (const navSelector of ["top-nav-links", "signature-collapse-links"]) {
        const [articleNav] = findAll(articleDoc, (node) =>
          hasClass(node, navSelector),
        );
        const [blogLink] = findAll(
          articleNav,
          (node) =>
            node.tagName === "a" && attribute(node, "href") === "/blog/",
        );
        assert.equal(attribute(blogLink, "aria-current"), undefined);
        assert.equal(attribute(blogLink, "data-active"), "true");
      }
    }

    // 3. Built section archive <time> elements carry valid ISO datetime attributes.
    for (const section of ["blog", "note", "project"]) {
      const archiveDoc = readBuiltPage(section);
      const timeNodes = findAll(
        archiveDoc,
        (node) =>
          node.tagName === "time" && hasClass(node, "collection-archive-date"),
      );
      assert.ok(timeNodes.length > 0, `expected archive dates in /${section}/`);
      for (const timeNode of timeNodes) {
        const datetime = attribute(timeNode, "datetime");
        assert.match(
          datetime ?? "",
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/,
        );
      }
    }

    // 4. Across all built HTML pages: og:locale matches <html lang>, #home-shell-search is not aria-hidden, and no roleless <div> carries aria-label.
    const htmlFiles = listBuiltHtmlFiles();
    assert.ok(htmlFiles.length > 0);
    for (const htmlFile of htmlFiles) {
      const doc = parse(readFileSync(htmlFile, "utf8"));
      const [htmlNode] = findAll(doc, (node) => node.tagName === "html");
      if (!htmlNode) continue;

      const lang = attribute(htmlNode, "lang");
      const [ogLocaleMeta] = findAll(
        doc,
        (node) =>
          node.tagName === "meta" &&
          attribute(node, "property") === "og:locale",
      );
      if (ogLocaleMeta) {
        const expectedLocale = lang === "zh-CN" ? "zh_CN" : "en_US";
        assert.equal(
          attribute(ogLocaleMeta, "content"),
          expectedLocale,
          `og:locale mismatch in ${htmlFile} for lang=${lang}`,
        );
      }

      const [searchContainer] = findAll(
        doc,
        (node) => attribute(node, "id") === "home-shell-search",
      );
      if (searchContainer) {
        assert.equal(attribute(searchContainer, "aria-hidden"), undefined);
      }

      const invalidLabeledDivs = findAll(
        doc,
        (node) =>
          node.tagName === "div" &&
          attribute(node, "aria-label") !== undefined &&
          attribute(node, "role") === undefined,
      );
      assert.equal(
        invalidLabeledDivs.length,
        0,
        `found roleless <div> with aria-label in ${htmlFile}`,
      );
    }
  },
);
