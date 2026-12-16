import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

const layoutSource = await readFile(
  new URL("../src/layouts/BaseLayout.astro", import.meta.url),
  "utf8",
);
const tokensSource = await readFile(
  new URL("../src/style/base/tokens.css", import.meta.url),
  "utf8",
);
const walineSource = await readFile(
  new URL(
    "../src/style/components/content/waline-comments.css",
    import.meta.url,
  ),
  "utf8",
);
const momentGallerySource = await readFile(
  new URL("../src/style/components/moment/moment-gallery.css", import.meta.url),
  "utf8",
);

const bootstrapScriptMatch = layoutSource.match(
  /<script is:inline>\s*(\(function \(\) \{\s*var root = document\.documentElement;[\s\S]*?\}\)\(\);)\s*<\/script>/,
);
assert.ok(bootstrapScriptMatch, "expected inline theme bootstrap script");
const bootstrapScript = bootstrapScriptMatch[1];

function createMeta(initialContent) {
  let content = initialContent;
  return {
    getAttribute(name) {
      return name === "content" ? content : null;
    },
    setAttribute(name, value) {
      if (name === "content") content = String(value);
    },
    get content() {
      return content;
    },
  };
}

function createDocument({
  theme = "light",
  themeMode = "system",
  rejectOnlyLight = false,
} = {}) {
  let colorScheme = "";
  const style = {
    backgroundColor: "",
    get colorScheme() {
      return colorScheme;
    },
    set colorScheme(value) {
      if (rejectOnlyLight && value === "only light") return;
      colorScheme = value;
    },
  };
  const themeColorMeta = createMeta("#ffffff");
  const colorSchemeMeta = createMeta("light dark");
  const listeners = new Map();
  return {
    documentElement: {
      dataset: { theme, themeMode },
      style,
    },
    cookie: "",
    themeColorMeta,
    colorSchemeMeta,
    querySelector(selector) {
      if (selector === 'meta[name="theme-color"]') return themeColorMeta;
      if (selector === 'meta[name="color-scheme"]') return colorSchemeMeta;
      return null;
    },
    addEventListener(type, listener) {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    dispatchEvent(type, event) {
      for (const listener of listeners.get(type) ?? []) {
        listener(event);
      }
    },
  };
}

function runBootstrap({
  storedMode = "",
  prefersDark = true,
  rejectOnlyLight = false,
} = {}) {
  const doc = createDocument({ rejectOnlyLight });
  const storage = new Map();
  if (storedMode) storage.set("theme-preference", storedMode);
  runInNewContext(bootstrapScript, {
    document: doc,
    matchMedia: () => ({ matches: prefersDark }),
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
  });
  return { doc, storage };
}

test("theme bootstrap runs after meta tags it updates and before first-paint assets", () => {
  const bootstrapIndex = layoutSource.indexOf(
    'var storageKey = "theme-preference"',
  );
  const themeColorIndex = layoutSource.indexOf(
    '<meta name="theme-color" content="#ffffff" />',
  );
  const colorSchemeIndex = layoutSource.indexOf(
    '<meta name="color-scheme" content="light dark" />',
  );
  const biotifPreloadIndex = layoutSource.indexOf(
    "<!-- The body face is enough to start loading Biotif without blocking text. -->",
  );

  assert.notEqual(bootstrapIndex, -1, "expected theme bootstrap marker");
  assert.notEqual(themeColorIndex, -1, "expected theme-color meta marker");
  assert.notEqual(colorSchemeIndex, -1, "expected color-scheme meta marker");
  assert.notEqual(biotifPreloadIndex, -1, "expected Biotif preload marker");

  assert.ok(
    themeColorIndex < bootstrapIndex,
    "theme-color must precede the bootstrap so it can be updated",
  );
  assert.ok(
    colorSchemeIndex < bootstrapIndex,
    "color-scheme must precede the bootstrap so it can be updated before first paint",
  );
  assert.ok(
    bootstrapIndex < biotifPreloadIndex,
    "theme bootstrap must precede the Biotif preload marker",
  );
});

test("bootstrap opts light mode out of Android auto-dark while keeping dark/system accurate", () => {
  const lightInDarkBrowser = runBootstrap({
    storedMode: "light",
    prefersDark: true,
  });
  assert.equal(
    lightInDarkBrowser.doc.documentElement.dataset.themeMode,
    "light",
  );
  assert.equal(lightInDarkBrowser.doc.documentElement.dataset.theme, "light");
  assert.equal(
    lightInDarkBrowser.doc.documentElement.style.colorScheme,
    "only light",
  );
  assert.equal(lightInDarkBrowser.doc.colorSchemeMeta.content, "only light");
  assert.equal(lightInDarkBrowser.doc.themeColorMeta.content, "#ffffff");

  const darkInDarkBrowser = runBootstrap({
    storedMode: "dark",
    prefersDark: true,
  });
  assert.equal(darkInDarkBrowser.doc.documentElement.dataset.themeMode, "dark");
  assert.equal(darkInDarkBrowser.doc.documentElement.dataset.theme, "dark");
  assert.equal(darkInDarkBrowser.doc.documentElement.style.colorScheme, "dark");
  assert.equal(darkInDarkBrowser.doc.colorSchemeMeta.content, "dark");
  assert.equal(darkInDarkBrowser.doc.themeColorMeta.content, "#000000");

  const systemInDarkBrowser = runBootstrap({ prefersDark: true });
  assert.equal(
    systemInDarkBrowser.doc.documentElement.dataset.themeMode,
    "system",
  );
  assert.equal(systemInDarkBrowser.doc.documentElement.dataset.theme, "dark");
  assert.equal(
    systemInDarkBrowser.doc.documentElement.style.colorScheme,
    "dark",
  );
  assert.equal(systemInDarkBrowser.doc.colorSchemeMeta.content, "dark");

  const systemInLightBrowser = runBootstrap({ prefersDark: false });
  assert.equal(
    systemInLightBrowser.doc.documentElement.dataset.themeMode,
    "system",
  );
  assert.equal(systemInLightBrowser.doc.documentElement.dataset.theme, "light");
  assert.equal(
    systemInLightBrowser.doc.documentElement.style.colorScheme,
    "only light",
  );
  assert.equal(systemInLightBrowser.doc.colorSchemeMeta.content, "only light");

  const legacyFallback = runBootstrap({
    storedMode: "light",
    prefersDark: true,
    rejectOnlyLight: true,
  });
  assert.equal(legacyFallback.doc.documentElement.style.colorScheme, "light");
  assert.equal(legacyFallback.doc.colorSchemeMeta.content, "only light");
});

test("astro:before-swap preserves color-scheme meta and root style across navigations", () => {
  const { doc } = runBootstrap({ storedMode: "light", prefersDark: true });
  const nextDoc = createDocument();
  doc.dispatchEvent("astro:before-swap", { newDocument: nextDoc });

  assert.equal(nextDoc.documentElement.dataset.themeMode, "light");
  assert.equal(nextDoc.documentElement.dataset.theme, "light");
  assert.equal(nextDoc.documentElement.style.colorScheme, "only light");
  assert.equal(nextDoc.documentElement.style.backgroundColor, "#ffffff");
  assert.equal(nextDoc.themeColorMeta.content, "#ffffff");
  assert.equal(nextDoc.colorSchemeMeta.content, "only light");
});

test("stylesheets opt light mode out of browser auto-dark without breaking inheritance", () => {
  assert.match(tokensSource, /color-scheme:\s*only light;/);
  assert.match(walineSource, /color-scheme:\s*only light;/);
  assert.doesNotMatch(momentGallerySource, /color-scheme:\s*light dark;/);
});
