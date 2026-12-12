import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  cleanupHomeShellSearch,
  initHomeShellSearch,
} from "../src/scripts/home-shell-search.ts";

const EXPECTED_CSS_PRIMARY =
  "https://unpkg.com/@algolia/sitesearch@1.0.14/dist/search.min.css";
const EXPECTED_CSS_FALLBACK =
  "https://cdn.jsdelivr.net/npm/@algolia/sitesearch@1.0.14/dist/search.min.css";
const EXPECTED_SCRIPT_PRIMARY =
  "https://unpkg.com/@algolia/sitesearch@1.0.14/dist/search.min.js";
const EXPECTED_SCRIPT_FALLBACK =
  "https://cdn.jsdelivr.net/npm/@algolia/sitesearch@1.0.14/dist/search.min.js";
const EXPECTED_CSS_INTEGRITY =
  "sha384-pgofof6ATMTFXVWpwfLahj0fqttJy7NtY3okMfmFloOmzpaIIpSoPNfOAy5Us2DK";
const EXPECTED_SCRIPT_INTEGRITY =
  "sha384-CYDMH2LTcf/m9fSqjNZYOqfPq5CSCecUGBH/r+r3AZRjKkF3zx0+33hyT5BCl7ZV";

const TEST_SEARCH_CONFIG = {
  applicationId: "TEST_APP_ID",
  apiKey: "TEST_SEARCH_API_KEY",
  indexName: "astro_star_posts",
  attributes: {
    primaryText: "headline",
    secondaryText: "excerpt",
    tertiaryText: "url",
    url: "url",
    image: undefined,
  },
  darkMode: false,
};

const flushMicrotasks = async (turns = 12) => {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
};

function setupSearchDom(t, { theme = "light" } = {}) {
  class MockElement extends EventTarget {
    tagName;
    id = "";
    rel = "";
    href = "";
    src = "";
    async = false;
    disabled = false;
    integrity = "";
    crossOrigin = null;
    isConnected = false;
    parentNode = null;
    dataset = {};
    attributes = new Map();
    children = [];
    clicks = 0;

    constructor(tagName = "div") {
      super();
      this.tagName = tagName.toUpperCase();
    }

    setAttribute(name, value) {
      const stringValue = String(value);
      this.attributes.set(name, stringValue);
      if (name === "id") this.id = stringValue;
    }

    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    removeAttribute(name) {
      this.attributes.delete(name);
    }

    append(...nodes) {
      for (const node of nodes) {
        node.parentNode = this;
        node.isConnected = this.isConnected;
        this.children.push(node);
      }
    }

    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter(
          (child) => child !== this,
        );
        this.parentNode = null;
      }
      this.setConnected(false);
    }

    setConnected(connected) {
      this.isConnected = connected;
      for (const child of this.children) {
        child.setConnected(connected);
      }
    }

    click() {
      this.clicks += 1;
      if (!this.disabled) {
        this.dispatchEvent(new Event("click"));
      }
    }

    matches(selector) {
      if (selector === "#home-shell-search") {
        return this.id === "home-shell-search";
      }
      if (selector === ".sitesearch-button") {
        return this.getAttribute("class") === "sitesearch-button";
      }
      const attrMatch = selector.match(/^\[([a-z0-9-]+)\]$/i);
      if (attrMatch) {
        return this.hasAttribute(attrMatch[1]);
      }
      return false;
    }

    querySelector(selector) {
      for (const child of this.children) {
        if (child.matches(selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    }
  }

  const documentElement = new MockElement("html");
  documentElement.isConnected = true;
  documentElement.dataset = { theme };

  const head = new MockElement("head");
  head.isConnected = true;

  const body = new MockElement("body");
  body.isConnected = true;

  const createPageShell = () => {
    const trigger = new MockElement("button");
    trigger.setAttribute("data-home-shell-search-trigger", "");
    const container = new MockElement("div");
    container.setAttribute("id", "home-shell-search");
    container.setAttribute("data-home-shell-search-container", "");
    return { trigger, container };
  };

  let shell = createPageShell();
  body.append(shell.trigger, shell.container);

  const frames = [];
  const consoleErrors = [];
  const originalConsoleError = console.error;
  console.error = (...args) => {
    consoleErrors.push(args);
  };

  const browser = Object.assign(new EventTarget(), {
    requestAnimationFrame(callback) {
      frames.push(callback);
      return frames.length;
    },
  });

  const doc = Object.assign(new EventTarget(), {
    documentElement,
    head,
    body,
    createElement: (tag) => new MockElement(tag),
    querySelector(selector) {
      return head.querySelector(selector) ?? body.querySelector(selector);
    },
  });

  const initCalls = [];
  const destroyCalls = [];
  const installSiteSearchGlobal = ({ renderButton = true } = {}) => {
    browser.SiteSearch = {
      init(options) {
        initCalls.push(options);
        const target = doc.querySelector(options.container);
        if (target && renderButton) {
          target.children = [];
          const internalButton = new MockElement("button");
          internalButton.setAttribute("class", "sitesearch-button");
          target.append(internalButton);
        }
      },
      destroy(selector) {
        destroyCalls.push(selector);
        const target = doc.querySelector(selector);
        if (target) {
          target.children = [];
        }
      },
    };
  };

  const swapRouteDom = ({ preservePersistedHead = true } = {}) => {
    if (!preservePersistedHead) {
      head.children = [];
    } else {
      head.children = head.children.filter((node) =>
        node.hasAttribute("data-astro-transition-persist"),
      );
    }

    for (const child of [...body.children]) {
      child.remove();
    }

    shell = createPageShell();
    body.append(shell.trigger, shell.container);
    return shell;
  };

  const dispatchCmdK = ({ ctrlKey = false, metaKey = !ctrlKey } = {}) => {
    let prevented = false;
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      key: "k",
      metaKey,
      ctrlKey,
      preventDefault() {
        prevented = true;
      },
    });
    doc.dispatchEvent(event);
    return { event, prevented };
  };

  const replacements = {
    window: browser,
    document: doc,
    HTMLElement: MockElement,
    HTMLButtonElement: MockElement,
    HTMLScriptElement: MockElement,
    HTMLLinkElement: MockElement,
  };
  const originals = new Map();
  for (const [key, value] of Object.entries(replacements)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }

  t.after(() => {
    cleanupHomeShellSearch();
    console.error = originalConsoleError;
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  return {
    MockElement,
    browser,
    doc,
    head,
    body,
    documentElement,
    frames,
    consoleErrors,
    initCalls,
    destroyCalls,
    get trigger() {
      return shell.trigger;
    },
    get container() {
      return shell.container;
    },
    installSiteSearchGlobal,
    swapRouteDom,
    dispatchCmdK,
  };
}

test("HomeShellScripts wires cleanupHomeShellSearch into astro:before-swap cleanup", async () => {
  const homeShellScriptsSource = await readFile(
    new URL("../src/components/layout/HomeShellScripts.astro", import.meta.url),
    "utf8",
  );
  const searchScriptSource = await readFile(
    new URL("../src/scripts/home-shell-search.ts", import.meta.url),
    "utf8",
  );

  assert.match(homeShellScriptsSource, /cleanupHomeShellSearch/);
  assert.match(
    homeShellScriptsSource,
    /const cleanupHomeShellBeforeSwap = \(\) => \{[\s\S]*?runHomeShellCleanup\("search", cleanupHomeShellSearch\);/,
  );
  assert.ok(searchScriptSource.includes(EXPECTED_CSS_INTEGRITY));
  assert.ok(searchScriptSource.includes(EXPECTED_SCRIPT_INTEGRITY));
  assert.match(searchScriptSource, /crossOrigin\s*=\s*"anonymous"/);
  assert.match(
    searchScriptSource,
    /setAttribute\(\s*"data-astro-transition-persist",\s*"home-shell-sitesearch-style",?\s*\)/,
  );
  assert.match(searchScriptSource, /container\.isConnected/);
});

test("search injects SHA-384 SRI, crossOrigin=anonymous, and astro transition persistence on primary CDN assets", async (t) => {
  const page = setupSearchDom(t);
  initHomeShellSearch(TEST_SEARCH_CONFIG);

  page.trigger.click();
  await flushMicrotasks();

  const link = page.head.children.find((node) => node.tagName === "LINK");
  const script = page.head.children.find((node) => node.tagName === "SCRIPT");

  assert.ok(link, "expected SiteSearch stylesheet link in <head>");
  assert.equal(link.rel, "stylesheet");
  assert.equal(link.href, EXPECTED_CSS_PRIMARY);
  assert.equal(link.integrity, EXPECTED_CSS_INTEGRITY);
  assert.equal(link.crossOrigin, "anonymous");
  assert.equal(
    link.getAttribute("data-astro-transition-persist"),
    "home-shell-sitesearch-style",
  );

  assert.ok(script, "expected SiteSearch script in <head>");
  assert.equal(script.src, EXPECTED_SCRIPT_PRIMARY);
  assert.equal(script.async, true);
  assert.equal(script.integrity, EXPECTED_SCRIPT_INTEGRITY);
  assert.equal(script.crossOrigin, "anonymous");

  page.installSiteSearchGlobal();
  script.dispatchEvent(new Event("load"));
  await flushMicrotasks();

  assert.equal(page.initCalls.length, 1);
  assert.equal(page.initCalls[0].container, "#home-shell-search");
  assert.equal(page.initCalls[0].darkMode, false);
  assert.equal(page.container.dataset.searchInitialized, "true");
  assert.equal(page.container.dataset.searchTheme, "light");

  const internalButton = page.container.querySelector(".sitesearch-button");
  assert.ok(internalButton);
  assert.equal(internalButton.clicks, 1);
  assert.equal(page.consoleErrors.length, 0);
});

test("search falls back to cdn.jsdelivr.net with identical SRI when unpkg fails", async (t) => {
  const page = setupSearchDom(t);
  initHomeShellSearch(TEST_SEARCH_CONFIG);

  page.trigger.click();
  await flushMicrotasks();

  const primaryLink = page.head.children.find(
    (node) => node.tagName === "LINK",
  );
  const primaryScript = page.head.children.find(
    (node) => node.tagName === "SCRIPT",
  );
  assert.equal(primaryLink?.href, EXPECTED_CSS_PRIMARY);
  assert.equal(primaryScript?.src, EXPECTED_SCRIPT_PRIMARY);

  primaryLink.dispatchEvent(new Event("error"));
  primaryScript.dispatchEvent(new Event("error"));
  await flushMicrotasks();

  assert.equal(primaryLink.isConnected, false);
  assert.equal(primaryScript.isConnected, false);

  const fallbackLink = page.head.children.find(
    (node) => node.tagName === "LINK",
  );
  const fallbackScript = page.head.children.find(
    (node) => node.tagName === "SCRIPT",
  );

  assert.ok(fallbackLink, "expected fallback jsDelivr stylesheet link");
  assert.equal(fallbackLink.href, EXPECTED_CSS_FALLBACK);
  assert.equal(fallbackLink.integrity, EXPECTED_CSS_INTEGRITY);
  assert.equal(fallbackLink.crossOrigin, "anonymous");
  assert.equal(
    fallbackLink.getAttribute("data-astro-transition-persist"),
    "home-shell-sitesearch-style",
  );

  assert.ok(fallbackScript, "expected fallback jsDelivr script");
  assert.equal(fallbackScript.src, EXPECTED_SCRIPT_FALLBACK);
  assert.equal(fallbackScript.integrity, EXPECTED_SCRIPT_INTEGRITY);
  assert.equal(fallbackScript.crossOrigin, "anonymous");

  page.installSiteSearchGlobal();
  fallbackScript.dispatchEvent(new Event("load"));
  await flushMicrotasks();

  assert.equal(page.initCalls.length, 1);
  assert.equal(page.container.dataset.searchInitialized, "true");
  assert.equal(page.container.querySelector(".sitesearch-button")?.clicks, 1);
});

test("search cleans up dead tags when both CDNs fail so subsequent attempts can retry", async (t) => {
  const page = setupSearchDom(t);
  initHomeShellSearch(TEST_SEARCH_CONFIG);

  page.trigger.click();
  await flushMicrotasks();

  page.head.children
    .find((node) => node.tagName === "LINK")
    ?.dispatchEvent(new Event("error"));
  page.head.children
    .find((node) => node.tagName === "SCRIPT")
    ?.dispatchEvent(new Event("error"));
  await flushMicrotasks();

  page.head.children
    .find((node) => node.tagName === "LINK")
    ?.dispatchEvent(new Event("error"));
  page.head.children
    .find((node) => node.tagName === "SCRIPT")
    ?.dispatchEvent(new Event("error"));
  await flushMicrotasks();

  assert.equal(page.head.children.length, 0);
  assert.equal(page.trigger.disabled, false);

  // Retry after total CDN outage recovers cleanly.
  page.trigger.click();
  await flushMicrotasks();

  const retryLink = page.head.children.find((node) => node.tagName === "LINK");
  const retryScript = page.head.children.find(
    (node) => node.tagName === "SCRIPT",
  );
  assert.equal(retryLink?.href, EXPECTED_CSS_PRIMARY);
  assert.equal(retryScript?.src, EXPECTED_SCRIPT_PRIMARY);

  page.installSiteSearchGlobal();
  retryScript.dispatchEvent(new Event("load"));
  await flushMicrotasks();

  assert.equal(page.initCalls.length, 1);
  assert.equal(page.container.dataset.searchInitialized, "true");
});

test("cleanupHomeShellSearch destroys active SiteSearch instance and preserves or restores styles across swaps", async (t) => {
  const page = setupSearchDom(t);
  page.installSiteSearchGlobal();
  initHomeShellSearch(TEST_SEARCH_CONFIG);

  page.trigger.click();
  await flushMicrotasks();

  const firstContainer = page.container;
  assert.equal(firstContainer.dataset.searchInitialized, "true");
  assert.equal(firstContainer.dataset.searchTheme, "light");

  const destroyCountBeforeCleanup = page.destroyCalls.length;
  cleanupHomeShellSearch();

  assert.equal(page.destroyCalls.length, destroyCountBeforeCleanup + 1);
  assert.equal(page.destroyCalls.at(-1), "#home-shell-search");
  assert.equal(firstContainer.dataset.searchInitialized, undefined);
  assert.equal(firstContainer.dataset.searchTheme, undefined);

  // Persisted stylesheet survives normal ClientRouter head swap without duplication.
  page.swapRouteDom({ preservePersistedHead: true });
  initHomeShellSearch(TEST_SEARCH_CONFIG);
  page.trigger.click();
  await flushMicrotasks();

  const linksAfterPersistedSwap = page.head.children.filter(
    (node) => node.tagName === "LINK",
  );
  assert.equal(linksAfterPersistedSwap.length, 1);
  assert.equal(page.container.dataset.searchInitialized, "true");

  // Even if head was stripped on fallback swap, opening search restores the stylesheet.
  cleanupHomeShellSearch();
  page.swapRouteDom({ preservePersistedHead: false });
  initHomeShellSearch(TEST_SEARCH_CONFIG);
  page.trigger.click();
  await flushMicrotasks();

  const restoredLinks = page.head.children.filter(
    (node) => node.tagName === "LINK",
  );
  assert.equal(restoredLinks.length, 1);
  assert.equal(restoredLinks[0].integrity, EXPECTED_CSS_INTEGRITY);
});

test("navigating away mid-download skips detached container initialization and polling", async (t) => {
  const page = setupSearchDom(t);
  initHomeShellSearch(TEST_SEARCH_CONFIG);

  const oldContainer = page.container;
  page.trigger.click();
  await flushMicrotasks();

  const pendingScript = page.head.children.find(
    (node) => node.tagName === "SCRIPT",
  );
  assert.ok(pendingScript);

  // Detach old container before script load resolves (simulating mid-download route change).
  oldContainer.remove();
  assert.equal(oldContainer.isConnected, false);

  page.installSiteSearchGlobal();
  pendingScript.dispatchEvent(new Event("load"));
  await flushMicrotasks();

  assert.equal(page.initCalls.length, 0);
  assert.equal(page.frames.length, 0);
  assert.equal(oldContainer.dataset.searchInitialized, undefined);
  assert.equal(page.consoleErrors.length, 0);
});

test("Cmd/Ctrl+K lazily initializes once, yields to SiteSearch while mounted, and re-inits on theme change or route swap", async (t) => {
  const page = setupSearchDom(t, { theme: "light" });
  page.installSiteSearchGlobal();
  initHomeShellSearch(TEST_SEARCH_CONFIG);

  // 1. Before initialization: shell intercepts Cmd+K and opens SiteSearch.
  const firstShortcut = page.dispatchCmdK({ metaKey: true });
  await flushMicrotasks();

  assert.equal(firstShortcut.prevented, true);
  assert.equal(page.initCalls.length, 1);
  assert.equal(page.initCalls[0].darkMode, false);
  const mountedButton = page.container.querySelector(".sitesearch-button");
  assert.equal(mountedButton?.clicks, 1);

  // 2. While already initialized with matching theme: shell does NOT intercept Cmd/Ctrl+K.
  const secondShortcut = page.dispatchCmdK({ metaKey: true });
  const ctrlShortcut = page.dispatchCmdK({ ctrlKey: true });
  await flushMicrotasks();

  assert.equal(secondShortcut.prevented, false);
  assert.equal(ctrlShortcut.prevented, false);
  assert.equal(page.initCalls.length, 1);
  assert.equal(mountedButton?.clicks, 1);

  // 3. When theme changes to dark: shell intercepts Cmd+K and re-initializes with darkMode=true.
  page.documentElement.dataset.theme = "dark";
  const darkThemeShortcut = page.dispatchCmdK({ metaKey: true });
  await flushMicrotasks();

  assert.equal(darkThemeShortcut.prevented, true);
  assert.equal(page.initCalls.length, 2);
  assert.equal(page.initCalls[1].darkMode, true);
  assert.equal(page.container.dataset.searchTheme, "dark");
  assert.equal(page.container.querySelector(".sitesearch-button")?.clicks, 1);

  // 4. After ClientRouter swap + cleanup: shell intercepts Cmd+K again for the new container.
  cleanupHomeShellSearch();
  page.swapRouteDom({ preservePersistedHead: true });
  initHomeShellSearch(TEST_SEARCH_CONFIG);

  const postSwapShortcut = page.dispatchCmdK({ metaKey: true });
  await flushMicrotasks();

  assert.equal(postSwapShortcut.prevented, true);
  assert.equal(page.initCalls.length, 3);
  assert.equal(page.container.dataset.searchInitialized, "true");
  assert.equal(page.container.querySelector(".sitesearch-button")?.clicks, 1);
});
