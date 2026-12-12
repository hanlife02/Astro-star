import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanupHomeShellContentImageLightbox,
  initHomeShellContentImageLightbox,
} from "../src/scripts/home-shell-content-image-lightbox.ts";
import { initHomeShellRouteTransitionLock } from "../src/scripts/home-shell-route-transition-lock.ts";

function toDataAttribute(prop) {
  return `data-${String(prop).replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`;
}

function createDomEnvironment(t, { reducedMotion = false } = {}) {
  let activeElement = null;
  let nextTimerId = 0;
  const timers = new Map();
  const motionMedia = { matches: reducedMotion };
  const browser = Object.assign(new EventTarget(), {
    scrollY: 0,
    location: new URL("https://astro-star.example/posts/demo/"),
    matchMedia(query) {
      return query.includes("prefers-reduced-motion")
        ? motionMedia
        : { matches: false };
    },
    setTimeout(callback, delay) {
      const id = ++nextTimerId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  });

  class ClassList {
    #element;

    constructor(element) {
      this.#element = element;
    }

    #tokens() {
      return this.#element.className.split(/\s+/).filter(Boolean);
    }

    add(...names) {
      const set = new Set(this.#tokens());
      names.forEach((name) => set.add(name));
      this.#element.className = [...set].join(" ");
    }

    remove(...names) {
      const set = new Set(this.#tokens());
      names.forEach((name) => set.delete(name));
      this.#element.className = [...set].join(" ");
    }

    contains(name) {
      return this.#tokens().includes(name);
    }
  }

  class MockElement extends EventTarget {
    tagName;
    id = "";
    className = "";
    hidden = false;
    textContent = "";
    parentElement = null;
    children = [];
    attributes = new Map();
    classList = new ClassList(this);
    dataset;

    constructor(tagName) {
      super();
      this.tagName = String(tagName).toUpperCase();
      this.dataset = new Proxy(
        {},
        {
          get: (_target, prop) => {
            if (typeof prop !== "string") return undefined;
            return this.attributes.get(toDataAttribute(prop));
          },
          set: (_target, prop, value) => {
            if (typeof prop === "string") {
              this.setAttribute(toDataAttribute(prop), String(value));
            }
            return true;
          },
          deleteProperty: (_target, prop) => {
            if (typeof prop === "string") {
              this.removeAttribute(toDataAttribute(prop));
            }
            return true;
          },
          has: (_target, prop) =>
            typeof prop === "string" &&
            this.attributes.has(toDataAttribute(prop)),
        },
      );
    }

    setAttribute(name, value) {
      const normalizedValue = String(value);
      this.attributes.set(name, normalizedValue);
      if (name === "id") this.id = normalizedValue;
      if (name === "class") this.className = normalizedValue;
    }

    getAttribute(name) {
      if (name === "id") return this.id || null;
      if (name === "class") return this.className || null;
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === "id") this.id = "";
      if (name === "class") this.className = "";
    }

    hasAttribute(name) {
      return this.getAttribute(name) !== null;
    }

    append(...nodes) {
      for (const node of nodes) {
        if (node instanceof MockElement) {
          node.remove();
          node.parentElement = this;
          this.children.push(node);
        }
      }
    }

    remove() {
      if (!this.parentElement) return;
      const siblings = this.parentElement.children;
      const index = siblings.indexOf(this);
      if (index !== -1) siblings.splice(index, 1);
      this.parentElement = null;
    }

    matches(selector) {
      return selector
        .split(",")
        .some((part) => matchesSingleSelector(this, part.trim()));
    }

    closest(selector) {
      let current = this;
      while (current) {
        if (current.matches(selector)) return current;
        current = current.parentElement;
      }
      return null;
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

  class MockHTMLElement extends MockElement {
    focus() {
      activeElement = this;
    }
  }

  class MockButtonElement extends MockHTMLElement {
    type = "submit";

    constructor() {
      super("BUTTON");
    }
  }

  class MockImageElement extends MockHTMLElement {
    decoding = "auto";
    currentSrc = "";
    srcMutations = [];

    constructor() {
      super("IMG");
    }

    get alt() {
      return this.getAttribute("alt") ?? "";
    }

    set alt(value) {
      this.setAttribute("alt", String(value));
    }

    get src() {
      const raw = this.getAttribute("src");
      if (!raw) return "";
      try {
        return new URL(raw, browser.location.href).href;
      } catch {
        return raw;
      }
    }

    set src(value) {
      const next = String(value);
      this.srcMutations.push(`set:${next}`);
      this.setAttribute("src", next);
    }

    removeAttribute(name) {
      if (name === "src") {
        this.srcMutations.push("remove:src");
      }
      super.removeAttribute(name);
    }
  }

  class MockAnchorElement extends MockHTMLElement {
    target = "";

    constructor() {
      super("A");
    }

    get href() {
      const raw = this.getAttribute("href");
      if (!raw) return "";
      try {
        return new URL(raw, browser.location.href).href;
      } catch {
        return raw;
      }
    }

    set href(value) {
      this.setAttribute("href", String(value));
    }
  }

  class MockAreaElement extends MockHTMLElement {
    target = "";

    constructor() {
      super("AREA");
    }
  }

  function matchesAtom(element, atom) {
    if (!atom) return false;
    if (atom.startsWith("#")) return element.id === atom.slice(1);
    if (atom.startsWith(".")) return element.classList.contains(atom.slice(1));
    const attrMatch = atom.match(/^\[([a-zA-Z0-9-]+)='([^']*)'\]$/);
    if (attrMatch) {
      return element.getAttribute(attrMatch[1]) === attrMatch[2];
    }
    return element.tagName.toLowerCase() === atom.toLowerCase();
  }

  function matchesSingleSelector(element, selector) {
    const parts = selector.split(/\s+/).filter(Boolean);
    if (parts.length === 0) return false;
    if (!matchesAtom(element, parts.at(-1))) return false;

    let current = element.parentElement;
    for (let index = parts.length - 2; index >= 0; index -= 1) {
      while (current && !matchesAtom(current, parts[index])) {
        current = current.parentElement;
      }
      if (!current) return false;
      current = current.parentElement;
    }

    return true;
  }

  const documentElement = new MockHTMLElement("HTML");
  const body = new MockHTMLElement("BODY");
  documentElement.append(body);

  const doc = Object.assign(new EventTarget(), {
    documentElement,
    body,
    createElement(tagName) {
      const normalized = String(tagName).toLowerCase();
      if (normalized === "button") return new MockButtonElement();
      if (normalized === "img") return new MockImageElement();
      if (normalized === "a") return new MockAnchorElement();
      if (normalized === "area") return new MockAreaElement();
      return new MockHTMLElement(normalized);
    },
    getElementById(id) {
      return documentElement.querySelector(`#${id}`);
    },
    querySelector(selector) {
      return documentElement.querySelector(selector);
    },
  });
  Object.defineProperty(doc, "activeElement", {
    configurable: true,
    get: () => activeElement,
  });

  const replacements = {
    window: browser,
    document: doc,
    Element: MockElement,
    HTMLElement: MockHTMLElement,
    HTMLButtonElement: MockButtonElement,
    HTMLImageElement: MockImageElement,
    HTMLAnchorElement: MockAnchorElement,
    HTMLAreaElement: MockAreaElement,
  };
  const originals = new Map();
  for (const [key, value] of Object.entries(replacements)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }

  t.after(() => {
    cleanupHomeShellContentImageLightbox();
    timers.clear();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  function createFigure({ src, alt, captionText, linkHref }) {
    const figure = doc.createElement("figure");
    figure.className = "content-image-figure";

    const image = doc.createElement("img");
    image.src = src;
    image.alt = alt;

    if (linkHref !== undefined) {
      const anchor = doc.createElement("a");
      anchor.setAttribute("href", linkHref);
      anchor.append(image);
      figure.append(anchor);
    } else {
      figure.append(image);
    }

    if (captionText) {
      const caption = doc.createElement("figcaption");
      caption.className = "content-image-caption";
      caption.textContent = captionText;
      figure.append(caption);
    }

    body.append(figure);
    return { figure, image };
  }

  function buildComposedPath(target) {
    const path = [];
    let current = target;
    while (current) {
      path.push(current);
      current = current.parentElement;
    }
    path.push(doc, browser);
    return path;
  }

  function click(target, init = {}) {
    const event = new Event("click", { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      target: { configurable: true, value: target },
      button: { configurable: true, value: init.button ?? 0 },
      metaKey: { configurable: true, value: Boolean(init.metaKey) },
      ctrlKey: { configurable: true, value: Boolean(init.ctrlKey) },
      altKey: { configurable: true, value: Boolean(init.altKey) },
      shiftKey: { configurable: true, value: Boolean(init.shiftKey) },
      composedPath: {
        configurable: true,
        value: () => buildComposedPath(target),
      },
    });
    doc.dispatchEvent(event);
    return event;
  }

  function keydown(target, key) {
    const event = new Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      target: { configurable: true, value: target },
      key: { configurable: true, value: key },
    });
    doc.dispatchEvent(event);
    return event;
  }

  function flushTimers() {
    const pending = [...timers.entries()];
    timers.clear();
    for (const [, entry] of pending) {
      entry.callback();
    }
  }

  return {
    browser,
    doc,
    body,
    documentElement,
    motionMedia,
    timers,
    createFigure,
    click,
    keydown,
    flushTimers,
  };
}

test("clicking a plain .content-image-figure img opens the lightbox", (t) => {
  const env = createDomEnvironment(t);
  const { image } = env.createFigure({
    src: "/images/astro-star.jpg",
    alt: "Starfield photo",
    captionText: "Deep sky exposure",
  });
  image.focus();

  initHomeShellContentImageLightbox();

  const event = env.click(image);
  const lightbox = env.doc.getElementById("content-image-lightbox");
  assert.equal(event.defaultPrevented, true);
  assert.ok(lightbox);
  assert.equal(lightbox.hidden, false);
  assert.equal(lightbox.dataset.lightboxState, "open");
  assert.equal(
    env.documentElement.classList.contains("content-image-lightbox-open"),
    true,
  );

  const lightboxImage = lightbox.querySelector(".content-image-lightbox-image");
  const lightboxCaption = lightbox.querySelector(
    ".content-image-lightbox-caption",
  );
  const closeButton = lightbox.querySelector(".content-image-lightbox-close");
  assert.equal(
    lightboxImage.src,
    "https://astro-star.example/images/astro-star.jpg",
  );
  assert.equal(lightboxImage.alt, "Starfield photo");
  assert.equal(lightboxCaption.textContent, "Deep sky exposure");
  assert.equal(lightboxCaption.hidden, false);
  assert.equal(env.doc.activeElement, closeButton);
});

test("clicking or pressing Enter on a linked .content-image-figure a img does not open the lightbox or preventDefault", (t) => {
  const env = createDomEnvironment(t);
  const externalFigure = env.createFigure({
    src: "/images/badge.svg",
    alt: "Astro repository",
    linkHref: "https://github.com/withastro/astro",
  });
  const internalFigure = env.createFigure({
    src: "/images/post-cover.jpg",
    alt: "Related article",
    linkHref: "/posts/next-article/",
  });

  initHomeShellRouteTransitionLock();
  initHomeShellContentImageLightbox();

  const externalClick = env.click(externalFigure.image);
  assert.equal(externalClick.defaultPrevented, false);
  assert.equal(env.doc.getElementById("content-image-lightbox"), null);
  assert.equal(env.documentElement.dataset.routeTransitioning, undefined);

  const externalKey = env.keydown(externalFigure.image, "Enter");
  assert.equal(externalKey.defaultPrevented, false);
  assert.equal(env.doc.getElementById("content-image-lightbox"), null);

  const internalClick = env.click(internalFigure.image);
  assert.equal(internalClick.defaultPrevented, false);
  assert.equal(env.doc.getElementById("content-image-lightbox"), null);
  assert.equal(env.documentElement.dataset.routeTransitioning, "true");
});

test("reopening a different image clears stale src, closing state is not treated as open, and reduced motion closes synchronously", (t) => {
  const env = createDomEnvironment(t, { reducedMotion: false });
  const first = env.createFigure({
    src: "/images/first.jpg",
    alt: "First image",
    captionText: "First caption",
  });
  const second = env.createFigure({
    src: "/images/second.jpg",
    alt: "Second image",
    captionText: "Second caption",
  });

  initHomeShellContentImageLightbox();

  first.image.focus();
  env.click(first.image);

  const lightbox = env.doc.getElementById("content-image-lightbox");
  const lightboxImage = lightbox.querySelector(".content-image-lightbox-image");
  const lightboxCaption = lightbox.querySelector(
    ".content-image-lightbox-caption",
  );
  assert.equal(lightbox.dataset.lightboxState, "open");
  assert.equal(
    lightboxImage.getAttribute("src"),
    "https://astro-star.example/images/first.jpg",
  );

  // Trigger animated close: enters 180ms "closing" transition.
  env.keydown(env.body, "Escape");
  assert.equal(lightbox.hidden, false);
  assert.equal(lightbox.dataset.lightboxState, "closing");
  assert.equal(env.timers.size, 1);

  // While "closing", Tab and Escape must not treat the dialog as open.
  second.image.focus();
  const tabDuringClosing = env.keydown(second.image, "Tab");
  assert.equal(tabDuringClosing.defaultPrevented, false);
  assert.equal(env.doc.activeElement, second.image);

  const activeTimerId = [...env.timers.keys()][0];
  env.keydown(second.image, "Escape");
  assert.deepEqual([...env.timers.keys()], [activeTimerId]);

  // Complete the 180ms closing timer.
  env.flushTimers();
  assert.equal(lightbox.hidden, true);
  assert.equal(lightbox.dataset.lightboxState, "closed");
  assert.equal(env.doc.activeElement, first.image);

  // Opening a different image clears the previous src attribute before setting the new src.
  lightboxImage.srcMutations.length = 0;
  env.click(second.image);
  assert.deepEqual(lightboxImage.srcMutations, [
    "remove:src",
    "set:https://astro-star.example/images/second.jpg",
  ]);
  assert.equal(lightboxCaption.textContent, "Second caption");
  assert.equal(lightbox.dataset.lightboxState, "open");

  // Reduced motion closes synchronously without scheduling a 180ms timeout.
  env.motionMedia.matches = true;
  second.image.focus();
  env.click(second.image);
  lightboxImage.srcMutations.length = 0;
  // Reopening the same image does not clear src unnecessarily.
  env.click(second.image);
  assert.deepEqual(lightboxImage.srcMutations, [
    "set:https://astro-star.example/images/second.jpg",
  ]);

  env.keydown(env.body, "Escape");
  assert.equal(env.timers.size, 0);
  assert.equal(lightbox.hidden, true);
  assert.equal(lightbox.dataset.lightboxState, "closed");
});

test("initHomeShellRouteTransitionLock safely ignores malformed href links without throwing", (t) => {
  const env = createDomEnvironment(t);
  initHomeShellRouteTransitionLock();

  for (const badHref of [
    "http://",
    "https://[invalid]",
    "http://exa mple.com",
  ]) {
    const brokenLink = env.doc.createElement("a");
    brokenLink.setAttribute("href", badHref);
    brokenLink.textContent = "Broken link";
    env.body.append(brokenLink);

    let clickEvent;
    assert.doesNotThrow(() => {
      clickEvent = env.click(brokenLink);
    });
    assert.equal(clickEvent.defaultPrevented, false);
    assert.equal(env.documentElement.dataset.routeTransitioning, undefined);
  }

  const validLinksAnchor = env.doc.createElement("a");
  validLinksAnchor.setAttribute("href", "/links/");
  env.body.append(validLinksAnchor);

  const validClick = env.click(validLinksAnchor);
  assert.equal(validClick.defaultPrevented, false);
  assert.equal(env.documentElement.dataset.routeTransitioning, "true");
  assert.equal(env.documentElement.dataset.disablePanelTransition, "true");
});
