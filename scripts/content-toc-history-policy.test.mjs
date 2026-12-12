import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { initHomeShellContentToc } from "../src/scripts/home-shell-content-toc.ts";

const tocScriptSource = await readFile(
  new URL("../src/scripts/home-shell-content-toc.ts", import.meta.url),
  "utf8",
);

test("TOC anchor replacement preserves history.state in source policy", () => {
  assert.match(
    tocScriptSource,
    /history\.replaceState\(\s*history\.state,\s*"",\s*`#\$\{entry\.heading\.id\}`\s*\)/,
  );
  assert.doesNotMatch(tocScriptSource, /history\.replaceState\(\s*null\b/);
});

function setupTocDom(
  t,
  { initialState = { index: 2, scrollX: 0, scrollY: 120 } } = {},
) {
  class FakeElement extends EventTarget {
    id = "";
    dataset = {};
    offsetTop = 0;
    offsetHeight = 28;
    clientHeight = 240;
    scrollHeight = 240;
    scrollTop = 0;
    attributes = new Map();
    classes = new Set();
    style = {
      props: new Map(),
      setProperty(key, value) {
        this.props.set(key, value);
      },
    };
    classList = {
      toggle: (name, force) => {
        const shouldHave = force ?? !this.classes.has(name);
        if (shouldHave) this.classes.add(name);
        else this.classes.delete(name);
        return shouldHave;
      },
      contains: (name) => this.classes.has(name),
    };
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    scrollTo({ top = 0 } = {}) {
      this.scrollTop = top;
    }
    getBoundingClientRect() {
      return {
        top: 0,
        bottom: 28,
        left: 0,
        right: 200,
        width: 200,
        height: 28,
      };
    }
    querySelector() {
      return null;
    }
    querySelectorAll() {
      return [];
    }
    closest() {
      return null;
    }
  }

  class FakeAnchorElement extends FakeElement {}

  const scrollCalls = [];
  const createSection = (id, index) => {
    const heading = new FakeElement();
    heading.id = id;
    heading.scrollIntoView = (options) => {
      scrollCalls.push({ id, options });
    };

    const item = new FakeElement();
    item.offsetTop = index * 32;

    const link = new FakeAnchorElement();
    link.setAttribute("href", `#${id}`);
    link.closest = (selector) =>
      selector === ".content-toc-item" ? item : null;

    return { id, heading, item, link };
  };

  const sections = [
    createSection("section-intro", 0),
    createSection("section-details", 1),
    createSection("section-summary", 2),
  ];
  const headingsById = new Map(sections.map((s) => [s.id, s.heading]));

  const contentPage = new FakeElement();
  contentPage.querySelector = (selector) => {
    if (!selector.startsWith("#")) return null;
    return headingsById.get(selector.slice(1)) ?? null;
  };

  const tocList = new FakeElement();
  tocList.querySelectorAll = (selector) =>
    selector === ".content-toc-link" ? sections.map((s) => s.link) : [];

  const toc = new FakeElement();
  toc.querySelector = (selector) =>
    selector === ".content-toc-list" ? tocList : null;

  const locationState = { hash: "" };
  const replaceStateCalls = [];
  const fakeHistory = {
    state: initialState,
    replaceState(data, unused, url) {
      replaceStateCalls.push({ data, unused, url });
      this.state = data;
      if (typeof url === "string" && url.startsWith("#")) {
        locationState.hash = url;
      }
    },
  };

  const motionMedia = { matches: false };
  const browser = Object.assign(new EventTarget(), {
    scrollY: 120,
    innerHeight: 800,
    location: locationState,
    performance: { now: () => 1000 },
    matchMedia: () => motionMedia,
    getComputedStyle: () => ({ overflowY: "auto", overflow: "auto" }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });

  const doc = Object.assign(new EventTarget(), {
    documentElement: { scrollHeight: 2400 },
    querySelector(selector) {
      if (selector === "[data-home-shell-content-page]") return contentPage;
      if (selector === "[data-home-shell-content-toc]") return toc;
      return null;
    },
  });

  class FakeIntersectionObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  const replacements = {
    window: browser,
    document: doc,
    history: fakeHistory,
    HTMLElement: FakeElement,
    HTMLAnchorElement: FakeAnchorElement,
    IntersectionObserver: FakeIntersectionObserver,
    CSS: { escape: (value) => String(value) },
  };

  const originals = new Map();
  for (const [key, value] of Object.entries(replacements)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }

  t.after(() => {
    browser.__homeShellContentTocCleanup?.();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  initHomeShellContentToc();

  return {
    sections,
    fakeHistory,
    locationState,
    replaceStateCalls,
    scrollCalls,
  };
}

test("clicking TOC anchor links updates hash while preserving Astro ClientRouter history.state", (t) => {
  const routerState = { index: 2, scrollX: 0, scrollY: 120 };
  const {
    sections,
    fakeHistory,
    locationState,
    replaceStateCalls,
    scrollCalls,
  } = setupTocDom(t, { initialState: routerState });

  const detailsClick = new Event("click", { cancelable: true });
  sections[1].link.dispatchEvent(detailsClick);

  assert.equal(detailsClick.defaultPrevented, true);
  assert.equal(locationState.hash, "#section-details");
  assert.equal(fakeHistory.state, routerState);
  assert.deepEqual(fakeHistory.state, { index: 2, scrollX: 0, scrollY: 120 });
  assert.equal(sections[1].link.getAttribute("aria-current"), "location");
  assert.equal(sections[1].link.classList.contains("is-active"), true);
  assert.equal(scrollCalls.length, 1);
  assert.equal(scrollCalls[0].id, "section-details");

  const summaryClick = new Event("click", { cancelable: true });
  sections[2].link.dispatchEvent(summaryClick);

  assert.equal(locationState.hash, "#section-summary");
  assert.equal(fakeHistory.state, routerState);
  assert.deepEqual(fakeHistory.state, { index: 2, scrollX: 0, scrollY: 120 });
  assert.equal(replaceStateCalls.length, 2);
  assert.deepEqual(
    replaceStateCalls.map((call) => call.url),
    ["#section-details", "#section-summary"],
  );
  assert.ok(replaceStateCalls.every((call) => call.data === routerState));
});
