import assert from "node:assert/strict";
import test from "node:test";
import {
  computeCanvasScale,
  createFramePacer,
} from "../src/scripts/home-shell-background-perf.ts";
import {
  cleanupHomeShellCodeRainBackground,
  initHomeShellCodeRainBackground,
} from "../src/scripts/home-shell-code-rain-background.ts";
import {
  cleanupHomeShellConstellationBackground,
  initHomeShellConstellationBackground,
} from "../src/scripts/home-shell-constellation-background.ts";
import {
  cleanupHomeShellContentBackground,
  initHomeShellContentBackground,
} from "../src/scripts/home-shell-content-background.ts";
import {
  cleanupHomeShellHomeBackground,
  initHomeShellHomeBackground,
} from "../src/scripts/home-shell-home-background.ts";
import {
  cleanupHomeShellMomentBackground,
  initHomeShellMomentBackground,
} from "../src/scripts/home-shell-moment-background.ts";
import {
  cleanupHomeShellContentVideo,
  initHomeShellContentVideo,
} from "../src/scripts/home-shell-content-video.ts";
import { initHomeShellMobileToc } from "../src/scripts/home-shell-mobile-toc.ts";

function installGlobals(t, replacements, onAfter) {
  const originals = new Map();
  for (const [key, value] of Object.entries(replacements)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  t.after(() => {
    onAfter?.();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
}

function createMediaFrame(tagName, source) {
  const attributes = new Map([["data-video-src", source]]);
  const calls = [];
  const media = Object.assign(new EventTarget(), {
    tagName,
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
    removeAttribute(name) {
      calls.push(`remove:${name}`);
      attributes.delete(name);
    },
    load() {
      calls.push("load");
    },
    play() {
      calls.push("play");
      return Promise.resolve();
    },
    pause() {
      calls.push("pause");
    },
  });
  const button = Object.assign(new EventTarget(), { hidden: false });
  const sourceLink = { hidden: true };
  const error = { hidden: true };

  return {
    calls,
    media,
    button,
    sourceLink,
    error,
    dataset: {},
    querySelector(selector) {
      if (selector === "[data-video-src]") return media;
      if (selector === "[data-video-play='true']") return button;
      if (selector === "[data-video-source-link='true']") return sourceLink;
      if (selector === "[data-video-error='true']") return error;
      return null;
    },
  };
}

test("cleanupHomeShellContentVideo exits PiP, pauses active video, and unloads video/iframe sources", async (t) => {
  const activeVideo = createMediaFrame("VIDEO", "/videos/active.mp4");
  const idleVideo = createMediaFrame("VIDEO", "/videos/idle.mp4");
  const activeIframe = createMediaFrame(
    "IFRAME",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  );
  let exitPipCalls = 0;
  const browser = new EventTarget();
  const doc = {
    pictureInPictureElement: null,
    exitPictureInPicture() {
      exitPipCalls += 1;
      doc.pictureInPictureElement = null;
      return Promise.resolve();
    },
    querySelectorAll(selector) {
      return selector === ".content-video-frame[data-video-player='true']"
        ? [activeVideo, idleVideo, activeIframe]
        : [];
    },
  };

  installGlobals(t, { window: browser, document: doc }, () => {
    cleanupHomeShellContentVideo();
  });

  initHomeShellContentVideo();
  activeVideo.button.dispatchEvent(new Event("click"));
  activeIframe.button.dispatchEvent(new Event("click"));
  doc.pictureInPictureElement = activeVideo.media;

  assert.equal(activeVideo.media.getAttribute("src"), "/videos/active.mp4");
  assert.equal(
    activeIframe.media.getAttribute("src"),
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  );

  cleanupHomeShellContentVideo();
  await Promise.resolve();

  assert.equal(exitPipCalls, 1);
  assert.equal(activeVideo.media.getAttribute("src"), null);
  assert.deepEqual(activeVideo.calls, [
    "load",
    "play",
    "pause",
    "remove:src",
    "load",
  ]);
  assert.equal(activeVideo.error.hidden, true);
  assert.equal(activeIframe.media.getAttribute("src"), null);
  assert.deepEqual(activeIframe.calls, ["remove:src"]);
  assert.deepEqual(idleVideo.calls, ["pause"]);

  activeVideo.button.dispatchEvent(new Event("click"));
  assert.equal(activeVideo.media.getAttribute("src"), null);
});

test("subscription-dialog handles HTML 502 responses cleanly and prevents drag-out backdrop dismissal", async (t) => {
  class FakeElement extends EventTarget {
    hidden = false;
    disabled = false;
    textContent = "";
    value = "";
    dataset = {};
    attributes = new Map();
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    focus() {}
  }

  let SubscriptionDialogClass;
  const registry = new Map();
  const customElementsMock = {
    define(name, ctor) {
      registry.set(name, ctor);
      SubscriptionDialogClass = ctor;
    },
    get(name) {
      return registry.get(name);
    },
  };

  let fetchResponder = async () => ({
    ok: true,
    json: async () => ({ email: true, bark: false, telegram: "" }),
  });

  const browser = new EventTarget();
  const doc = new EventTarget();
  installGlobals(t, {
    HTMLElement: FakeElement,
    customElements: customElementsMock,
    window: browser,
    document: doc,
    location: { pathname: "/blog/", search: "", hash: "" },
    history: { state: null, replaceState() {} },
    fetch: (...args) => fetchResponder(...args),
  });

  await import("../src/scripts/subscription-dialog.ts");
  SubscriptionDialogClass ??= customElementsMock.get("subscription-dialog");
  assert.ok(SubscriptionDialogClass);

  const trigger = new FakeElement();
  const closeButton = new FakeElement();
  const barkButton = Object.assign(new FakeElement(), {
    dataset: { channel: "bark" },
  });
  const emailButton = Object.assign(new FakeElement(), {
    dataset: { channel: "email" },
  });
  const telegram = new FakeElement();
  const channels = Object.assign(new FakeElement(), {
    querySelectorAll(selector) {
      return selector === "button" ? [barkButton, emailButton] : [];
    },
    querySelector(selector) {
      return selector === "a" ? telegram : null;
    },
  });

  const createForm = (channel) => {
    const input = new FakeElement();
    const submit = new FakeElement();
    return Object.assign(new FakeElement(), {
      hidden: true,
      dataset: { channelForm: channel },
      input,
      submit,
      reset() {
        input.value = "";
      },
      querySelector(selector) {
        if (selector === "button") return submit;
        if (selector === "input") return input;
        return null;
      },
    });
  };

  const barkForm = createForm("bark");
  const emailForm = createForm("email");
  const status = new FakeElement();
  const manage = Object.assign(new FakeElement(), { hidden: true });
  const rect = { left: 100, top: 100, right: 400, bottom: 300 };

  const dialog = Object.assign(new FakeElement(), {
    id: "subscription-dialog",
    open: false,
    showModal() {
      this.open = true;
    },
    close() {
      if (!this.open) return;
      this.open = false;
      this.dispatchEvent(new Event("close"));
    },
    getBoundingClientRect() {
      return rect;
    },
    querySelector(selector) {
      if (selector === ".channels") return channels;
      if (selector === '[role="status"]') return status;
      if (selector === "[data-manage]") return manage;
      if (selector === "[data-close]") return closeButton;
      if (selector === '[data-channel-form="bark"]') return barkForm;
      if (selector === '[data-channel-form="email"]') return emailForm;
      return null;
    },
    querySelectorAll(selector) {
      return selector === "form" ? [barkForm, emailForm] : [];
    },
  });

  const shellRoot = {
    querySelector(selector) {
      return selector === 'button[aria-controls="subscription-dialog"]'
        ? trigger
        : null;
    },
  };

  const host = new SubscriptionDialogClass();
  host.querySelector = (selector) => (selector === "dialog" ? dialog : null);
  host.closest = (selector) =>
    selector === "[data-home-shell-root]" ? shellRoot : null;
  host.connectedCallback();
  t.after(() => host.disconnectedCallback());

  const flushAsync = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };

  trigger.dispatchEvent(new Event("click"));
  await flushAsync();
  assert.equal(dialog.open, true);
  assert.equal(emailButton.disabled, false);

  emailButton.dispatchEvent(new Event("click"));
  emailForm.input.value = "reader@example.com";

  // Simulate HTML 502 Bad Gateway response whose .json() throws SyntaxError
  fetchResponder = async () => ({
    ok: false,
    status: 502,
    json: async () => {
      throw new SyntaxError(
        "Unexpected token '<', \"<html><body>502</body></html>\" is not valid JSON",
      );
    },
  });

  emailForm.dispatchEvent(new Event("submit", { cancelable: true }));
  await flushAsync();

  assert.equal(status.textContent, "Request failed. Please try again.");
  assert.doesNotMatch(status.textContent, /Unexpected token|SyntaxError/);
  assert.equal(emailForm.submit.disabled, false);

  // Structured JSON error messages are still preserved
  fetchResponder = async () => ({
    ok: false,
    status: 400,
    json: async () => ({ message: "Invalid email address." }),
  });
  emailForm.dispatchEvent(new Event("submit", { cancelable: true }));
  await flushAsync();
  assert.equal(status.textContent, "Invalid email address.");

  // Dragging selection from inside <input> and releasing outside dialog rect MUST NOT close dialog
  const pointerDownFromInput = new Event("pointerdown", { bubbles: true });
  Object.defineProperty(pointerDownFromInput, "target", {
    value: emailForm.input,
  });
  dialog.dispatchEvent(pointerDownFromInput);

  const dragReleaseClick = Object.assign(
    new Event("click", { bubbles: true }),
    {
      clientX: 20,
      clientY: 20,
      detail: 1,
    },
  );
  dialog.dispatchEvent(dragReleaseClick);
  assert.equal(dialog.open, true);
  assert.equal(emailForm.input.value, "reader@example.com");

  // Synthetic keyboard click (detail === 0) MUST NOT close dialog
  dialog.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  const keyboardClick = Object.assign(new Event("click", { bubbles: true }), {
    clientX: 0,
    clientY: 0,
    detail: 0,
  });
  dialog.dispatchEvent(keyboardClick);
  assert.equal(dialog.open, true);

  // Genuine backdrop pointerdown + click outside dialog rect closes dialog
  dialog.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  const backdropClick = Object.assign(new Event("click", { bubbles: true }), {
    clientX: 20,
    clientY: 20,
    detail: 1,
  });
  dialog.dispatchEvent(backdropClick);
  assert.equal(dialog.open, false);
});

test("home-shell-mobile-toc ignores Escape unless the mobile TOC drawer is open", (t) => {
  class FakeHTMLElement extends EventTarget {
    hidden = false;
    attributes = new Map();
    classes = new Set();
    classList = {
      add: (cls) => this.classes.add(cls),
      remove: (cls) => this.classes.delete(cls),
      contains: (cls) => this.classes.has(cls),
      toggle: (cls) => {
        if (this.classes.has(cls)) {
          this.classes.delete(cls);
          return false;
        }
        this.classes.add(cls);
        return true;
      },
    };
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    contains() {
      return false;
    }
  }
  class FakeButtonElement extends FakeHTMLElement {}

  const toc = new FakeHTMLElement();
  const latestArea = Object.assign(new FakeHTMLElement(), {
    querySelector: (selector) =>
      selector === ":scope > .content-toc" ? toc : null,
  });
  const fabStack = new FakeHTMLElement();
  const shell = Object.assign(new FakeHTMLElement(), {
    querySelector(selector) {
      if (selector === "[data-home-shell-latest]") return latestArea;
      if (selector === "[data-home-shell-fab]") return fabStack;
      return null;
    },
  });
  const tocButton = new FakeButtonElement();
  const tocMedia = Object.assign(new EventTarget(), { matches: true });

  const frames = [];
  let resizeEvents = 0;
  const browser = Object.assign(new EventTarget(), {
    matchMedia: () => tocMedia,
  });
  browser.addEventListener("resize", () => {
    resizeEvents += 1;
  });

  const doc = Object.assign(new EventTarget(), {
    querySelector: (selector) =>
      selector === "[data-home-shell-root]" ? shell : null,
    getElementById: (id) => (id === "toc-fab" ? tocButton : null),
  });

  const flushFrames = () => {
    const queued = frames.splice(0);
    queued.forEach((cb) => cb(0));
  };

  installGlobals(
    t,
    {
      window: browser,
      document: doc,
      HTMLElement: FakeHTMLElement,
      HTMLButtonElement: FakeButtonElement,
      Element: FakeHTMLElement,
      Node: FakeHTMLElement,
      requestAnimationFrame: (cb) => {
        frames.push(cb);
        return frames.length;
      },
    },
    () => {
      browser.__homeShellMobileTocCleanup?.();
    },
  );

  initHomeShellMobileToc();
  flushFrames();
  resizeEvents = 0;

  // Pressing Escape on desktop (mobile TOC closed) must not dispatch resize
  doc.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
  flushFrames();
  assert.equal(resizeEvents, 0);

  // Switch to mobile viewport (drawer still closed): Escape still must not dispatch resize
  tocMedia.matches = false;
  tocMedia.dispatchEvent(new Event("change"));
  flushFrames();
  resizeEvents = 0;

  doc.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
  flushFrames();
  assert.equal(resizeEvents, 0);

  // Open mobile TOC drawer: Escape closes drawer and syncs layout once
  tocButton.dispatchEvent(new Event("click"));
  flushFrames();
  assert.equal(shell.classList.contains("is-mobile-toc-open"), true);
  resizeEvents = 0;

  doc.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
  flushFrames();
  assert.equal(shell.classList.contains("is-mobile-toc-open"), false);
  assert.equal(tocButton.getAttribute("aria-expanded"), "false");
  assert.equal(resizeEvents, 1);
});

function setupConstellationTest(
  t,
  { reduced = false, width = 400, height = 300, maxDistance = "140" } = {},
) {
  const fillStyles = [];
  const stars = [];
  let pendingStarX = null;
  let lineToIndex = 0;
  let clearCount = 0;
  let rectReads = 0;

  const ctx = {
    lineWidth: 1,
    strokeStyle: "",
    _fillStyle: "",
    get fillStyle() {
      return this._fillStyle;
    },
    set fillStyle(value) {
      this._fillStyle = value;
      fillStyles.push(value);
    },
    setTransform() {},
    clearRect() {
      clearCount += 1;
      stars.length = 0;
    },
    beginPath() {
      pendingStarX = null;
      lineToIndex = 0;
    },
    moveTo(x) {
      pendingStarX = x;
    },
    lineTo(_x, y) {
      lineToIndex += 1;
      if (lineToIndex === 2 && pendingStarX !== null) {
        stars.push({ x: pendingStarX, y });
      }
    },
    closePath() {},
    stroke() {
      pendingStarX = null;
    },
    fill() {},
  };

  class FakeCanvasElement extends EventTarget {
    width = 0;
    height = 0;
    dataset = {
      density: "0.2",
      maxDistance,
      speed: "0.22",
    };
    getContext(type) {
      return type === "2d" ? ctx : null;
    }
    getBoundingClientRect() {
      rectReads += 1;
      return { left: 10, top: 20, width, height };
    }
  }

  const canvas = new FakeCanvasElement();
  const root = { dataset: { theme: "light" } };
  const reducedMedia = Object.assign(new EventTarget(), { matches: reduced });
  const observers = [];

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  }

  const frames = new Map();
  let nextRaf = 0;
  const requestFrame = (cb) => {
    const id = ++nextRaf;
    frames.set(id, cb);
    return id;
  };
  const cancelFrame = (id) => {
    frames.delete(id);
  };

  const browser = Object.assign(new EventTarget(), {
    devicePixelRatio: 1,
  });
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    documentElement: root,
    querySelector: (selector) =>
      selector === ".constellation-bg__canvas" ? canvas : null,
  });

  installGlobals(
    t,
    {
      window: browser,
      document: doc,
      HTMLCanvasElement: FakeCanvasElement,
      MutationObserver: FakeMutationObserver,
      matchMedia: () => reducedMedia,
      getComputedStyle: () => ({
        getPropertyValue(prop) {
          if (prop === "--fg" || prop === "--muted") {
            return root.dataset.theme === "dark" ? "#ffffff" : "#7d7d7d";
          }
          return "";
        },
      }),
      requestAnimationFrame: requestFrame,
      cancelAnimationFrame: cancelFrame,
    },
    () => {
      cleanupHomeShellConstellationBackground();
    },
  );

  initHomeShellConstellationBackground();

  const stepFrame = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((cb) => cb(0));
  };

  return {
    browser,
    doc,
    root,
    reducedMedia,
    observers,
    frames,
    fillStyles,
    stars,
    stepFrame,
    getClearCount: () => clearCount,
    getRectReads: () => rectReads,
  };
}

test("constellation background repaints on theme toggle under reduced motion and caches canvas rect on pointermove", (t) => {
  const env = setupConstellationTest(t, { reduced: true });

  assert.equal(env.frames.size, 0);
  assert.equal(env.getClearCount(), 1);
  assert.equal(env.getRectReads(), 1);
  assert.ok(env.fillStyles.at(-1)?.startsWith("rgba(125, 125, 125,"));

  // Theme change under prefers-reduced-motion immediately repaints with dark ink
  env.root.dataset.theme = "dark";
  env.observers[0].callback([]);
  assert.equal(env.getClearCount(), 2);
  assert.ok(env.fillStyles.at(-1)?.startsWith("rgba(255, 255, 255,"));

  // High-frequency pointermove uses cached rect without synchronous getBoundingClientRect()
  for (let i = 0; i < 25; i++) {
    env.browser.dispatchEvent(
      Object.assign(new Event("pointermove"), {
        clientX: 120 + i,
        clientY: 90 + i,
      }),
    );
  }
  assert.equal(env.getRectReads(), 1);

  // Resize refreshes cached rect and repaints static canvas
  env.browser.dispatchEvent(new Event("resize"));
  assert.equal(env.getRectReads(), 2);
  assert.equal(env.getClearCount(), 3);
});

test("constellation background bounds particle velocity under sustained pointer attraction and reacts to live reduced-motion changes", (t) => {
  const env = setupConstellationTest(t, {
    reduced: false,
    width: 160,
    height: 160,
    maxDistance: "320",
  });

  assert.equal(env.frames.size, 1);
  assert.equal(env.getRectReads(), 1);

  env.browser.dispatchEvent(
    Object.assign(new Event("pointermove"), {
      clientX: 90,
      clientY: 100,
    }),
  );
  assert.equal(env.getRectReads(), 1);

  // Advance 2500 frames under full-canvas pointer attraction; verify velocity stays capped
  for (let i = 0; i < 2500; i++) {
    env.stepFrame();
  }
  const activeBefore = env.stars.map((p) => ({ ...p }));
  env.stepFrame();
  const activeAfter = env.stars.map((p) => ({ ...p }));

  assert.equal(activeBefore.length, 40);
  const maxCappedStep = 0.22 * 1.1 * 2.5 + 0.01;
  for (let i = 0; i < activeBefore.length; i++) {
    const step = Math.hypot(
      activeAfter[i].x - activeBefore[i].x,
      activeAfter[i].y - activeBefore[i].y,
    );
    assert.ok(step <= maxCappedStep, `expected capped step, got ${step}`);
  }

  // After pointer leaves, particle speeds damp smoothly back to cruise range [0.35*speed, 1.10*speed]
  env.browser.dispatchEvent(new Event("pointerleave"));
  for (let i = 0; i < 320; i++) {
    env.stepFrame();
  }
  const relaxedBefore = env.stars.map((p) => ({ ...p }));
  env.stepFrame();
  const relaxedAfter = env.stars.map((p) => ({ ...p }));
  const maxCruiseStep = 0.22 * 1.1 + 0.01;
  for (let i = 0; i < relaxedBefore.length; i++) {
    const step = Math.hypot(
      relaxedAfter[i].x - relaxedBefore[i].x,
      relaxedAfter[i].y - relaxedBefore[i].y,
    );
    assert.ok(
      step <= maxCruiseStep,
      `expected damped cruise step <= ${maxCruiseStep}, got ${step}`,
    );
  }

  // Enabling prefers-reduced-motion stops the animation loop
  env.reducedMedia.matches = true;
  env.reducedMedia.dispatchEvent(new Event("change"));
  assert.equal(env.frames.size, 0);

  // Disabling prefers-reduced-motion resumes the animation loop
  env.reducedMedia.matches = false;
  env.reducedMedia.dispatchEvent(new Event("change"));
  assert.equal(env.frames.size, 1);
});

function setupMomentBackgroundTest(
  t,
  { reduced = false, width = 480, height = 320 } = {},
) {
  let clearCount = 0;
  let rectReads = 0;
  let cardRectReads = 0;
  const fillStyles = [];

  const makeGradient = () => ({
    addColorStop() {},
  });

  const ctx = {
    set fillStyle(value) {
      if (typeof value === "string") fillStyles.push(value);
    },
    set strokeStyle(_value) {},
    set lineWidth(_value) {},
    setTransform() {},
    clearRect() {
      clearCount += 1;
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    closePath() {},
    fillRect() {},
    fill() {},
    stroke() {},
    createRadialGradient: makeGradient,
    createLinearGradient: makeGradient,
  };

  class FakeCanvasElement extends EventTarget {
    width = 0;
    height = 0;
    parentElement = null;
    dataset = {
      density: "0.8",
      speed: "1",
    };
    getContext(type) {
      return type === "2d" ? ctx : null;
    }
    getBoundingClientRect() {
      rectReads += 1;
      return { left: 12, top: 16, width, height };
    }
  }

  const cardTarget = {
    closest(selector) {
      return selector === "[data-moment-card]" ? cardTarget : null;
    },
    getBoundingClientRect() {
      cardRectReads += 1;
      return { left: 80, top: 70, width: 160, height: 110 };
    },
  };

  const canvas = new FakeCanvasElement();
  const root = { dataset: { theme: "light" } };
  const reducedMedia = Object.assign(new EventTarget(), { matches: reduced });
  const observers = [];

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  }

  const frames = new Map();
  let nextRaf = 0;
  const requestFrame = (cb) => {
    const id = ++nextRaf;
    frames.set(id, cb);
    return id;
  };
  const cancelFrame = (id) => {
    frames.delete(id);
  };

  const browser = Object.assign(new EventTarget(), {
    devicePixelRatio: 1,
  });
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    documentElement: root,
    querySelector: (selector) =>
      selector === ".moment-bg__canvas" ? canvas : null,
  });

  installGlobals(
    t,
    {
      window: browser,
      document: doc,
      HTMLCanvasElement: FakeCanvasElement,
      MutationObserver: FakeMutationObserver,
      matchMedia: () => reducedMedia,
      getComputedStyle: () => ({
        getPropertyValue(prop) {
          if (prop === "--moment-bg-ink") {
            return root.dataset.theme === "dark" ? "#f0f5ff" : "#12161f";
          }
          return "";
        },
      }),
      requestAnimationFrame: requestFrame,
      cancelAnimationFrame: cancelFrame,
    },
    () => {
      cleanupHomeShellMomentBackground();
    },
  );

  initHomeShellMomentBackground();

  let now = 16.667;
  const stepFrame = () => {
    now += 16.667;
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((cb) => cb(now));
  };

  return {
    browser,
    root,
    reducedMedia,
    observers,
    frames,
    fillStyles,
    cardTarget,
    stepFrame,
    getClearCount: () => clearCount,
    getRectReads: () => rectReads,
    getCardRectReads: () => cardRectReads,
  };
}

test("moment background repaints on theme toggle under reduced motion and caches canvas & card rects on pointermove", (t) => {
  const env = setupMomentBackgroundTest(t, { reduced: true });

  assert.equal(env.frames.size, 0);
  assert.equal(env.getClearCount(), 1);
  assert.equal(env.getRectReads(), 1);
  assert.ok(env.fillStyles.at(-1)?.startsWith("rgba(18, 22, 31,"));

  env.root.dataset.theme = "dark";
  env.observers[0].callback([]);
  assert.equal(env.getClearCount(), 2);
  assert.ok(env.fillStyles.at(-1)?.startsWith("rgba(240, 245, 255,"));

  for (let i = 0; i < 20; i++) {
    const moveEvent = new Event("pointermove");
    Object.defineProperties(moveEvent, {
      clientX: { value: 110 + i },
      clientY: { value: 95 + i },
      target: { value: env.cardTarget },
    });
    env.browser.dispatchEvent(moveEvent);
  }
  assert.equal(env.getRectReads(), 1);
  assert.equal(env.getCardRectReads(), 1);

  env.browser.dispatchEvent(new Event("resize"));
  assert.equal(env.getRectReads(), 2);
  assert.equal(env.getClearCount(), 3);
});

test("moment background animates hover and card bloom smoothly and respects live reduced-motion toggles", (t) => {
  const env = setupMomentBackgroundTest(t, { reduced: false });

  assert.equal(env.frames.size, 1);
  const moveEvent = new Event("pointermove");
  Object.defineProperties(moveEvent, {
    clientX: { value: 140 },
    clientY: { value: 120 },
    target: { value: env.cardTarget },
  });
  env.browser.dispatchEvent(moveEvent);

  for (let i = 0; i < 30; i++) {
    env.stepFrame();
  }
  assert.equal(env.getRectReads(), 1);
  assert.equal(env.getCardRectReads(), 1);

  env.reducedMedia.matches = true;
  env.reducedMedia.dispatchEvent(new Event("change"));
  assert.equal(env.frames.size, 0);

  env.reducedMedia.matches = false;
  env.reducedMedia.dispatchEvent(new Event("change"));
  assert.equal(env.frames.size, 1);

  cleanupHomeShellMomentBackground();
  assert.equal(env.frames.size, 0);
  assert.equal(env.observers[0].disconnected, true);
});

function createSimpleCanvasEnv(
  t,
  { selector, dataset = {}, reduced = false, cssProps = {}, onCleanup },
) {
  let clearCount = 0;
  let rectReads = 0;
  let fillTextCalls = 0;
  let drawImageCalls = 0;
  const fillStyles = [];
  const strokeStyles = [];

  const makeGradient = () => ({ addColorStop() {} });

  const ctx = {
    globalAlpha: 1,
    font: "",
    textBaseline: "alphabetic",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    set fillStyle(value) {
      if (typeof value === "string") fillStyles.push(value);
    },
    set strokeStyle(value) {
      if (typeof value === "string") strokeStyles.push(value);
    },
    setTransform() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    clearRect() {
      clearCount += 1;
    },
    fillRect() {},
    fillText() {
      fillTextCalls += 1;
    },
    measureText(text) {
      return { width: text.length * 8 };
    },
    drawImage() {
      drawImageCalls += 1;
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    closePath() {},
    fill() {},
    stroke() {},
    createRadialGradient: makeGradient,
    createLinearGradient: makeGradient,
  };

  class FakeCanvasElement extends EventTarget {
    width = 0;
    height = 0;
    parentElement = null;
    dataset = { ...dataset };
    getContext(type) {
      return type === "2d" ? ctx : null;
    }
    getBoundingClientRect() {
      rectReads += 1;
      return { left: 0, top: 0, width: 640, height: 400 };
    }
  }

  const canvas = new FakeCanvasElement();
  const root = { dataset: { theme: "light" } };
  const reducedMedia = Object.assign(new EventTarget(), { matches: reduced });
  const observers = [];

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  }

  const frames = new Map();
  let nextRaf = 0;
  const requestFrame = (cb) => {
    const id = ++nextRaf;
    frames.set(id, cb);
    return id;
  };
  const cancelFrame = (id) => {
    frames.delete(id);
  };

  const browser = Object.assign(new EventTarget(), { devicePixelRatio: 1 });
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    documentElement: root,
    createElement: (tag) => (tag === "canvas" ? new FakeCanvasElement() : null),
    querySelector: (sel) => (sel === selector ? canvas : null),
  });

  installGlobals(
    t,
    {
      window: browser,
      document: doc,
      HTMLCanvasElement: FakeCanvasElement,
      MutationObserver: FakeMutationObserver,
      matchMedia: () => reducedMedia,
      getComputedStyle: () => ({
        getPropertyValue(prop) {
          const val = cssProps[prop];
          return typeof val === "function"
            ? val(root.dataset.theme)
            : (val ?? "");
        },
      }),
      requestAnimationFrame: requestFrame,
      cancelAnimationFrame: cancelFrame,
    },
    onCleanup,
  );

  let now = 16.667;
  const stepFrame = () => {
    now += 16.667;
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((cb) => cb(now));
  };

  return {
    browser,
    doc,
    root,
    reducedMedia,
    observers,
    frames,
    fillStyles,
    strokeStyles,
    stepFrame,
    getClearCount: () => clearCount,
    getRectReads: () => rectReads,
    getFillTextCalls: () => fillTextCalls,
    getDrawImageCalls: () => drawImageCalls,
  };
}

test("home snow background caches sprites, avoids pointermove reflow, and cleans up cleanly", (t) => {
  const env = createSimpleCanvasEnv(t, {
    selector: ".snow-bg__canvas",
    reduced: false,
    cssProps: {
      "--snow-ink": (theme) => (theme === "dark" ? "#ffffff" : "#646b77"),
      "--snow-alpha-scale": () => "0.72",
    },
    onCleanup: () => cleanupHomeShellHomeBackground(),
  });

  initHomeShellHomeBackground();
  assert.equal(env.frames.size, 1);
  assert.equal(env.getRectReads(), 1);

  for (let i = 0; i < 12; i++) {
    env.browser.dispatchEvent(
      Object.assign(new Event("pointermove"), {
        clientX: 120 + i * 5,
        clientY: 90 + i * 3,
      }),
    );
  }
  assert.equal(env.getRectReads(), 1);

  env.stepFrame();
  assert.ok(env.getDrawImageCalls() >= 32);

  env.reducedMedia.matches = true;
  env.reducedMedia.dispatchEvent(new Event("change"));
  assert.equal(env.frames.size, 0);

  cleanupHomeShellHomeBackground();
  assert.equal(env.observers[0].disconnected, true);
});

test("code-rain background paints keywords, handles reduced motion theme repaint, and cleans up", (t) => {
  const env = createSimpleCanvasEnv(t, {
    selector: ".coderain__canvas",
    dataset: {
      keywords: JSON.stringify(["Astro", "TypeScript", "MDX"]),
      count: "24",
    },
    reduced: true,
    cssProps: {
      "--coderain-ink": (theme) => (theme === "dark" ? "#f0f4fc" : "#141820"),
    },
    onCleanup: () => cleanupHomeShellCodeRainBackground(),
  });

  initHomeShellCodeRainBackground();
  assert.equal(env.frames.size, 0);
  assert.ok(env.getFillTextCalls() >= 20);
  assert.ok(env.fillStyles.at(-1)?.startsWith("rgba(20, 24, 32,"));

  env.root.dataset.theme = "dark";
  env.observers[0].callback([]);
  assert.ok(env.fillStyles.at(-1)?.startsWith("rgba(240, 244, 252,"));

  cleanupHomeShellCodeRainBackground();
  assert.equal(env.observers[0].disconnected, true);
});

test("content background stays asleep at 0 RAF when idle, wakes on pointermove, and auto-sleeps after settling", (t) => {
  const env = createSimpleCanvasEnv(t, {
    selector: ".content-bg__canvas",
    reduced: false,
    cssProps: {
      "--content-bg-ink": (theme) => (theme === "dark" ? "#f0f4fc" : "#12161f"),
      "--content-bg-grid-size": () => "24px",
      "--content-bg-grid-major-size": () => "120px",
    },
    onCleanup: () => cleanupHomeShellContentBackground(),
  });

  initHomeShellContentBackground();
  // Starts completely asleep (0% CPU) until cursor interacts
  assert.equal(env.frames.size, 0);
  assert.equal(env.getClearCount(), 0);

  env.browser.dispatchEvent(
    Object.assign(new Event("pointermove"), {
      clientX: 180,
      clientY: 140,
    }),
  );
  assert.equal(env.frames.size, 1);

  env.stepFrame();
  assert.equal(env.getClearCount(), 1);
  assert.equal(env.getRectReads(), 1);

  // After pointer stops moving, settles and auto-sleeps back to 0 active RAF frames
  for (let i = 0; i < 160; i++) {
    if (env.frames.size === 0) break;
    env.stepFrame();
  }
  assert.equal(
    env.frames.size,
    0,
    "expected content background RAF to auto-sleep after cursor becomes idle",
  );

  cleanupHomeShellContentBackground();
  assert.equal(env.observers[0].disconnected, true);
});

test("background perf helpers cap Retina/4K backing-store scale and pace 120Hz/idle/scroll frames", (t) => {
  installGlobals(t, {
    window: { devicePixelRatio: 2 },
  });

  // 4K/5K logical viewport at DPR 2 is capped by pixel budget instead of allocating 5120x2880
  const desktop4kScale = computeCanvasScale(2560, 1440, {
    mobile: false,
    coarsePointer: false,
    lowPower: false,
  });
  assert.equal(desktop4kScale, 1);

  // Standard laptop logical viewport stays crisp (~1.25-1.5x) without full 2x overdraw
  const laptopScale = computeCanvasScale(1440, 900, {
    mobile: false,
    coarsePointer: false,
    lowPower: false,
  });
  assert.ok(laptopScale >= 1.25 && laptopScale <= 1.5);

  // Mobile/coarse viewport caps DPR at <= 1.25; lowPower caps at 1
  const mobileScale = computeCanvasScale(390, 844, {
    mobile: true,
    coarsePointer: true,
    lowPower: false,
  });
  assert.equal(mobileScale, 1.25);

  const lowPowerScale = computeCanvasScale(1280, 720, {
    mobile: false,
    coarsePointer: false,
    lowPower: true,
  });
  assert.equal(lowPowerScale, 1);

  // Frame pacer drops intermediate 120Hz (8.3ms) frames when capped to 60fps interactive / 30fps idle / 20fps scroll
  const pacer = createFramePacer(
    () => ({ mobile: false, coarsePointer: false, lowPower: false }),
    { activeFps: 60, idleFps: 30, scrollFps: 20 },
  );
  assert.equal(pacer.shouldDraw(100, true, false).draw, true);
  assert.equal(pacer.shouldDraw(108.3, true, false).draw, false);
  assert.equal(pacer.shouldDraw(116.7, true, false).draw, true);
  // Idle ambient drifts at 30fps (skips 16.7ms step, draws at 33.4ms)
  assert.equal(pacer.shouldDraw(133.4, false, false).draw, false);
  assert.equal(pacer.shouldDraw(150.1, false, false).draw, true);
  // Active scrolling yields to 20fps (skips 33.4ms step, draws at 50.1ms)
  assert.equal(pacer.shouldDraw(183.5, true, true).draw, false);
  assert.equal(pacer.shouldDraw(200.2, true, true).draw, true);
});

test("content background ignores touch pointermove to keep mobile scrolling idle", (t) => {
  const contentEnv = createSimpleCanvasEnv(t, {
    selector: ".content-bg__canvas",
    reduced: false,
    cssProps: {
      "--content-bg-ink": () => "#12161f",
      "--content-bg-grid-size": () => "24px",
      "--content-bg-grid-major-size": () => "120px",
    },
    onCleanup: () => cleanupHomeShellContentBackground(),
  });
  initHomeShellContentBackground();
  contentEnv.browser.dispatchEvent(
    Object.assign(new Event("pointermove"), {
      clientX: 160,
      clientY: 120,
      pointerType: "touch",
    }),
  );
  assert.equal(contentEnv.frames.size, 0);
  cleanupHomeShellContentBackground();
});

test("code-rain animated mode caches keyword sprites and suspends during route transitions and lightbox", (t) => {
  const rainEnv = createSimpleCanvasEnv(t, {
    selector: ".coderain__canvas",
    dataset: {
      keywords: JSON.stringify(["Astro", "TypeScript", "MDX"]),
      count: "24",
    },
    reduced: false,
    cssProps: {
      "--coderain-ink": () => "#141820",
    },
    onCleanup: () => cleanupHomeShellCodeRainBackground(),
  });
  const rootClasses = new Set();
  rainEnv.root.classList = {
    add: (cls) => rootClasses.add(cls),
    remove: (cls) => rootClasses.delete(cls),
    contains: (cls) => rootClasses.has(cls),
  };

  initHomeShellCodeRainBackground();
  assert.equal(rainEnv.frames.size, 1);

  // First animated frame builds sprites once and blits every drop with drawImage
  rainEnv.stepFrame();
  const initialFillText = rainEnv.getFillTextCalls();
  const initialDrawImage = rainEnv.getDrawImageCalls();
  assert.ok(
    initialDrawImage >= 20,
    "expected animated code-rain to draw cached word sprites",
  );

  // Advance past 30fps idle interval (~34ms -> 2 steps of 16.667ms); sprite cache avoids extra fillText calls
  rainEnv.stepFrame();
  rainEnv.stepFrame();
  assert.equal(
    rainEnv.getFillTextCalls(),
    initialFillText,
    "expected cached word sprites to avoid re-rasterizing fillText on subsequent frames",
  );
  assert.ok(rainEnv.getDrawImageCalls() > initialDrawImage);

  // Route transition suspends rAF loop immediately and resumes once unlocked
  rainEnv.root.dataset.routeTransitioning = "true";
  rainEnv.observers[0].callback([]);
  assert.equal(rainEnv.frames.size, 0);

  delete rainEnv.root.dataset.routeTransitioning;
  rainEnv.observers[0].callback([]);
  assert.equal(rainEnv.frames.size, 1);

  // Fullscreen lightbox class also suspends rAF loop and resumes on close
  rainEnv.root.classList.add("moment-lightbox-open");
  rainEnv.observers[0].callback([]);
  assert.equal(rainEnv.frames.size, 0);

  rainEnv.root.classList.remove("moment-lightbox-open");
  rainEnv.observers[0].callback([]);
  assert.equal(rainEnv.frames.size, 1);

  cleanupHomeShellCodeRainBackground();
});
