import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { parse } from "parse5";
import {
  getConfiguredWalineServerURL,
  resetConfiguredWalineServerURLForTests,
} from "../src/scripts/home-shell-waline-config.ts";
import {
  cleanupHomeShellWalineComments,
  initHomeShellWalineComments,
  setWalineClientModuleForTests,
} from "../src/scripts/home-shell-waline.ts";
import { normalizeWalinePagePath } from "../src/utils/waline-page-path.ts";

const BUILD_ROOT = join(process.cwd(), "dist", "client");

function getAttribute(
  node: { attrs?: Array<{ name: string; value: string }> },
  name: string,
) {
  return node.attrs?.find((item) => item.name === name)?.value;
}

function hasAttribute(
  node: { attrs?: Array<{ name: string; value: string }> },
  name: string,
) {
  return Boolean(node.attrs?.some((item) => item.name === name));
}

function hasClass(
  node: { attrs?: Array<{ name: string; value: string }> },
  className: string,
) {
  return getAttribute(node, "class")?.split(/\s+/).includes(className) ?? false;
}

type Parse5Node = {
  tagName?: string;
  nodeName?: string;
  value?: string;
  attrs?: Array<{ name: string; value: string }>;
  childNodes?: Parse5Node[];
};

function findAll(
  node: Parse5Node,
  predicate: (candidate: Parse5Node) => boolean,
  matches: Parse5Node[] = [],
) {
  if (predicate(node)) matches.push(node);
  for (const child of node.childNodes ?? []) {
    findAll(child, predicate, matches);
  }
  return matches;
}

test("normalizeWalinePagePath escapes commas across homepage and content components", async () => {
  assert.equal(normalizeWalinePagePath("/"), "/");
  assert.equal(normalizeWalinePagePath("/404/"), "/404/");
  assert.equal(
    normalizeWalinePagePath("/blog/hello,world/"),
    "/blog/hello%2Cworld/",
  );
  assert.equal(
    normalizeWalinePagePath("note/one,two,three"),
    "/note/one%2Ctwo%2Cthree/",
  );

  const [
    indexSource,
    homeSiteStatsSource,
    walineCommentsSource,
    articleActionCardSource,
    contentMetadataSource,
  ] = await Promise.all([
    readFile(new URL("../src/pages/index.astro", import.meta.url), "utf8"),
    readFile(
      new URL("../src/server/home-site-stats.ts", import.meta.url),
      "utf8",
    ),
    readFile(
      new URL(
        "../src/components/content/WalineComments.astro",
        import.meta.url,
      ),
      "utf8",
    ),
    readFile(
      new URL(
        "../src/components/content/ArticleActionCard.astro",
        import.meta.url,
      ),
      "utf8",
    ),
    readFile(
      new URL(
        "../src/components/content/ContentMetadata.astro",
        import.meta.url,
      ),
      "utf8",
    ),
  ]);

  assert.match(indexSource, /buildHomeWalineSiteStatsPaths\(/);
  assert.match(homeSiteStatsSource, /normalizeWalinePagePath\(article\.href\)/);
  assert.match(
    walineCommentsSource,
    /import\s*\{\s*normalizeWalinePagePath\s*\}\s*from\s*"\.\.\/\.\.\/utils\/waline-page-path";/,
  );
  assert.doesNotMatch(walineCommentsSource, /const normalizeWalinePath\b/);
  assert.match(walineCommentsSource, /data-article-waline="true"/);
  assert.match(walineCommentsSource, /data-waline-path=\{articleRoutePath\}/);

  assert.match(
    articleActionCardSource,
    /import\s*\{\s*normalizeWalinePagePath\s*\}\s*from\s*"\.\.\/\.\.\/utils\/waline-page-path";/,
  );
  assert.match(
    articleActionCardSource,
    /const walinePath = normalizeWalinePagePath\(articleRoutePath\);/,
  );
  assert.match(articleActionCardSource, /data-waline-path=\{walinePath\}/);

  assert.match(
    contentMetadataSource,
    /import\s*\{\s*normalizeWalinePagePath\s*\}\s*from\s*"\.\.\/\.\.\/utils\/waline-page-path";/,
  );
  assert.match(
    contentMetadataSource,
    /const walinePath = normalizeWalinePagePath\(routePath\);/,
  );
  assert.equal(
    (contentMetadataSource.match(/data-path=\{walinePath\}/g) ?? []).length,
    2,
  );
});

test("getConfiguredWalineServerURL evicts transient failures and memoizes valid 200 responses", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetConfiguredWalineServerURLForTests();
  });

  resetConfiguredWalineServerURLForTests();
  let calls = 0;

  globalThis.fetch = (async () => {
    calls += 1;
    if (calls === 1) {
      return new Response("Bad Gateway", { status: 502 });
    }
    if (calls === 2) {
      throw new TypeError("Failed to fetch");
    }
    if (calls === 3) {
      return new Response("<html>not json</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return new Response(JSON.stringify({ serverURL: "waline.example.com" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  assert.equal(await getConfiguredWalineServerURL(), "");
  assert.equal(calls, 1, "HTTP 502 resolves to empty string");

  assert.equal(await getConfiguredWalineServerURL(), "");
  assert.equal(calls, 2, "next call retries after HTTP 502");

  assert.equal(await getConfiguredWalineServerURL(), "");
  assert.equal(calls, 3, "next call retries after network error");

  const [firstResolved, secondResolved] = await Promise.all([
    getConfiguredWalineServerURL(),
    getConfiguredWalineServerURL(),
  ]);
  assert.equal(firstResolved, "https://waline.example.com");
  assert.equal(secondResolved, "https://waline.example.com");
  assert.equal(calls, 4, "concurrent callers share the successful request");

  assert.equal(
    await getConfiguredWalineServerURL(),
    "https://waline.example.com",
  );
  assert.equal(calls, 4, "valid 200 response stays memoized");

  resetConfiguredWalineServerURLForTests();
  let emptyConfigCalls = 0;
  globalThis.fetch = (async () => {
    emptyConfigCalls += 1;
    return new Response(JSON.stringify({ serverURL: "" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  assert.equal(await getConfiguredWalineServerURL(), "");
  assert.equal(await getConfiguredWalineServerURL(), "");
  assert.equal(
    emptyConfigCalls,
    1,
    "legitimate empty 200 config is memoized without refetching",
  );
});

test("prerendered article pages always emit runtime-hydratable Waline comment hooks", () => {
  const archiveRoots = ["blog", "note", "project"];
  const articleHrefs: string[] = [];

  for (const section of archiveRoots) {
    const archiveFile = join(BUILD_ROOT, section, "index.html");
    assert.equal(
      existsSync(archiveFile),
      true,
      `missing built archive page: ${archiveFile}`,
    );
    const archiveDoc = parse(readFileSync(archiveFile, "utf8")) as Parse5Node;
    const links = findAll(archiveDoc, (node) =>
      hasClass(node, "collection-archive-link"),
    );
    for (const link of links) {
      const href = getAttribute(link, "href");
      if (href) articleHrefs.push(href);
    }
  }

  assert.ok(articleHrefs.length > 0, "expected at least one built article");

  for (const href of articleHrefs) {
    const expectedPath = normalizeWalinePagePath(href);
    const articleFile = join(BUILD_ROOT, href, "index.html");
    assert.equal(
      existsSync(articleFile),
      true,
      `missing built article page: ${articleFile}`,
    );
    const document = parse(readFileSync(articleFile, "utf8")) as Parse5Node;

    const [html] = findAll(document, (node) => node.tagName === "html");
    assert.equal(getAttribute(html, "data-waline-page-path"), expectedPath);

    const [commentsSection] = findAll(document, (node) =>
      hasClass(node, "article-comments"),
    );
    assert.ok(commentsSection, `missing .article-comments in ${href}`);
    assert.equal(
      getAttribute(commentsSection, "data-article-waline"),
      "true",
      `${href} must emit data-article-waline="true"`,
    );
    assert.equal(
      getAttribute(commentsSection, "data-waline-path"),
      expectedPath,
      `${href} must emit normalized data-waline-path`,
    );

    const [thread] = findAll(commentsSection, (node) =>
      hasAttribute(node, "data-waline-thread"),
    );
    const [emptyNotice] = findAll(commentsSection, (node) =>
      hasAttribute(node, "data-waline-empty"),
    );
    assert.ok(thread, `missing [data-waline-thread] in ${href}`);
    assert.ok(emptyNotice, `missing [data-waline-empty] in ${href}`);

    const configuredAtBuild = Boolean(
      getAttribute(commentsSection, "data-waline-server-url")?.trim(),
    );
    assert.equal(hasAttribute(thread, "hidden"), !configuredAtBuild);
    assert.equal(hasAttribute(emptyNotice, "hidden"), configuredAtBuild);

    const [actions] = findAll(document, (node) =>
      hasAttribute(node, "data-article-actions"),
    );
    assert.ok(actions, `missing [data-article-actions] in ${href}`);
    assert.equal(getAttribute(actions, "data-waline-path"), expectedPath);

    for (const counterClass of [
      "waline-comment-count",
      "waline-pageview-count",
    ]) {
      const [counter] = findAll(document, (node) =>
        hasClass(node, counterClass),
      );
      assert.ok(counter, `missing .${counterClass} in ${href}`);
      assert.equal(getAttribute(counter, "data-path"), expectedPath);
    }
  }
});

test("runtime Waline hydration reveals prerendered threads, restores TikZ fonts after head swaps, and cancels pending RAF on cleanup", async (t) => {
  class MockElement {
    tagName: string;
    id = "";
    rel = "";
    type = "";
    href = "";
    className = "";
    textContent = "";
    hidden = false;
    parentElement: MockElement | null = null;
    children: MockElement[] = [];
    private attributes = new Map<string, string>();
    dataset: Record<string, string>;

    constructor(tagName: string) {
      this.tagName = tagName.toUpperCase();
      const attributes = this.attributes;
      this.dataset = new Proxy(
        {},
        {
          get(_target, prop) {
            if (typeof prop !== "string") return undefined;
            const attrName = `data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
            return attributes.get(attrName);
          },
          set(_target, prop, value) {
            if (typeof prop !== "string") return false;
            const attrName = `data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
            attributes.set(attrName, String(value));
            return true;
          },
        },
      );
    }

    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
      if (name === "id") this.id = value;
      if (name === "href") this.href = value;
    }

    getAttribute(name: string) {
      if (name === "id" && this.id) return this.id;
      if (name === "href" && this.href) return this.href;
      return this.attributes.get(name) ?? null;
    }

    append(...nodes: MockElement[]) {
      for (const node of nodes) {
        node.parentElement = this;
        this.children.push(node);
      }
    }

    replaceWith(replacement: MockElement) {
      if (!this.parentElement) return;
      const siblings = this.parentElement.children;
      const index = siblings.indexOf(this);
      if (index !== -1) {
        replacement.parentElement = this.parentElement;
        siblings[index] = replacement;
      }
      this.parentElement = null;
    }

    closest() {
      return null;
    }

    cloneNode() {
      const copy = new MockElement(this.tagName);
      copy.id = this.id;
      copy.rel = this.rel;
      copy.type = this.type;
      copy.href = this.href;
      for (const [key, value] of this.attributes) {
        copy.setAttribute(key, value);
      }
      return copy;
    }

    querySelector(selector: string): MockElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector: string): MockElement[] {
      const matches: MockElement[] = [];
      const visit = (node: MockElement) => {
        for (const child of node.children) {
          if (
            (selector === "[data-waline-thread]" &&
              child.getAttribute("data-waline-thread") !== null) ||
            (selector === "[data-waline-empty]" &&
              child.getAttribute("data-waline-empty") !== null) ||
            (selector === ".article-comments-thread .wl-content" &&
              child.className === "wl-content") ||
            (selector === "pre > code, code" && child.tagName === "CODE")
          ) {
            matches.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return matches;
    }
  }

  const observers: Array<{
    callback: () => void;
    disconnected: boolean;
  }> = [];

  class MockMutationObserver {
    record: { callback: () => void; disconnected: boolean };

    constructor(callback: () => void) {
      this.record = { callback, disconnected: false };
      observers.push(this.record);
    }

    observe() {}

    disconnect() {
      this.record.disconnected = true;
    }
  }

  const head = new MockElement("head");
  const walineRoot = new MockElement("section");
  walineRoot.setAttribute("data-article-waline", "true");
  walineRoot.setAttribute("data-waline-path", "/blog/hello%2Cworld/");

  const walineThread = new MockElement("div");
  walineThread.className = "article-comments-thread";
  walineThread.setAttribute("data-waline-thread", "");
  walineThread.hidden = true;

  const emptyNotice = new MockElement("p");
  emptyNotice.className = "article-comments-empty";
  emptyNotice.setAttribute("data-waline-empty", "");
  emptyNotice.hidden = false;

  const wlContent = new MockElement("div");
  wlContent.className = "wl-content";
  const tikzCode = new MockElement("code");
  tikzCode.textContent =
    "\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}";
  wlContent.append(tikzCode);
  walineThread.append(wlContent);
  walineRoot.append(walineThread, emptyNotice);

  let tikzProcessorCalls = 0;
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrameId = 0;
  let cancelledFrameIds: number[] = [];

  const browserWindow = Object.assign(new EventTarget(), {
    __homeShellTikzJaxProcessor: () => {
      tikzProcessorCalls += 1;
    },
    requestAnimationFrame(callback: FrameRequestCallback) {
      const id = ++nextFrameId;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id: number) {
      cancelledFrameIds.push(id);
      frames.delete(id);
    },
  });

  const mockDocument = Object.assign(new EventTarget(), {
    head,
    createElement: (tag: string) => new MockElement(tag),
    getElementById: (id: string) =>
      head.children.find((child) => child.id === id) ?? null,
    querySelectorAll: (selector: string) =>
      selector === "[data-article-waline]" ? [walineRoot] : [],
    createTreeWalker: () => ({
      currentNode: null,
      nextNode: () => null,
    }),
  });

  const replacements: Record<string, unknown> = {
    window: browserWindow,
    document: mockDocument,
    HTMLElement: MockElement,
    MutationObserver: MockMutationObserver,
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
  };
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const originalFetch = globalThis.fetch;

  for (const [key, value] of Object.entries(replacements)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }

  const initCalls: Array<Record<string, unknown>> = [];
  let destroyedCount = 0;

  setWalineClientModuleForTests(async () => ({
    init(options) {
      initCalls.push(options as unknown as Record<string, unknown>);
      return {
        el: walineThread as unknown as HTMLElement,
        update() {},
        destroy() {
          destroyedCount += 1;
        },
      };
    },
  }));

  resetConfiguredWalineServerURLForTests();
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ serverURL: "https://waline.example.com" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

  t.after(() => {
    cleanupHomeShellWalineComments();
    setWalineClientModuleForTests(undefined);
    resetConfiguredWalineServerURLForTests();
    globalThis.fetch = originalFetch;
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  });

  // Simulate head after ClientRouter swap: __homeShellTikzJaxProcessor is cached on window,
  // while head.children starts empty (TikZ font stylesheet removed by head swap).
  assert.equal(head.children.length, 0);

  await initHomeShellWalineComments();
  await (
    browserWindow as unknown as {
      __homeShellTikzJaxRenderPromise?: Promise<void>;
    }
  ).__homeShellTikzJaxRenderPromise;

  assert.equal(walineThread.hidden, false, "thread unhidden after fallback");
  assert.equal(emptyNotice.hidden, true, "empty notice hidden after fallback");
  assert.equal(initCalls.length, 1);
  assert.equal(initCalls[0]?.serverURL, "https://waline.example.com");
  assert.equal(initCalls[0]?.path, "/blog/hello%2Cworld/");

  const fontLink = mockDocument.getElementById("home-shell-tikzjax-fonts");
  assert.ok(
    fontLink,
    "TikZJax font stylesheet must be restored even when processor is already cached",
  );
  assert.equal(fontLink.href, "https://tikzjax.com/v1/fonts.css");
  assert.equal(
    fontLink.getAttribute("data-astro-transition-persist"),
    "home-shell-tikzjax-fonts",
  );
  assert.equal(tikzProcessorCalls, 1);

  // Trigger a mutation so requestAnimationFrame queues a pending render, then cleanup immediately.
  assert.equal(observers.length, 1);
  observers[0]?.callback();
  assert.equal(frames.size, 1, "mutation schedules a requestAnimationFrame");

  cleanupHomeShellWalineComments();
  assert.equal(observers[0]?.disconnected, true);
  assert.equal(frames.size, 0, "cleanup cancels pending requestAnimationFrame");
  assert.equal(cancelledFrameIds.length, 1);
  assert.equal(destroyedCount, 1);

  // When neither build time nor runtime configures WALINE_SERVER_URL, keep thread hidden and reveal empty notice.
  resetConfiguredWalineServerURLForTests();
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ serverURL: "" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

  await initHomeShellWalineComments();
  assert.equal(walineThread.hidden, true);
  assert.equal(emptyNotice.hidden, false);
  assert.equal(initCalls.length, 1);
});
