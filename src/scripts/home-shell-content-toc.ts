type HeadingEntry = {
  item: HTMLElement;
  link: HTMLAnchorElement;
  heading: HTMLElement;
};

const ACTIVE_HEADING_ROOT_MARGIN = "-18% 0px -55% 0px";
const PAGE_EDGE_THRESHOLD = 4;
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";
const MANUAL_TOC_SCROLL_SETTLE_MS = 900;

type HomeShellContentTocWindow = Window & {
  __homeShellContentTocCleanup?: () => void;
};

export function initHomeShellContentToc() {
  const browserWindow = window as HomeShellContentTocWindow;
  browserWindow.__homeShellContentTocCleanup?.();

  const controller = new AbortController();
  let observer: IntersectionObserver | null = null;
  let resizeObserver: ResizeObserver | undefined;
  let progressFrame = 0;
  browserWindow.__homeShellContentTocCleanup = () => {
    if (progressFrame > 0) {
      window.cancelAnimationFrame(progressFrame);
    }

    observer?.disconnect();
    resizeObserver?.disconnect();
    controller.abort();
  };

  const contentPage = document.querySelector("[data-home-shell-content-page]");
  const toc = document.querySelector("[data-home-shell-content-toc]");
  const tocList = toc?.querySelector(".content-toc-list");
  const tocProgress = toc?.querySelector("[data-content-toc-progress]");
  const tocHighlight = toc?.querySelector("[data-content-toc-highlight]");
  const motionMedia = window.matchMedia(REDUCED_MOTION_MEDIA_QUERY);

  if (
    !(contentPage instanceof HTMLElement) ||
    !(toc instanceof HTMLElement) ||
    !(tocList instanceof HTMLElement)
  )
    return;

  const links = Array.from(tocList.querySelectorAll(".content-toc-link"));
  if (links.length === 0) return;

  const headingEntries: HeadingEntry[] = links
    .map((link) => {
      if (!(link instanceof HTMLAnchorElement)) return null;

      const targetId = link.getAttribute("href")?.replace(/^#/, "") ?? "";
      if (!targetId) return null;

      const heading = contentPage.querySelector(`#${CSS.escape(targetId)}`);
      if (!(heading instanceof HTMLElement)) return null;

      const item = link.closest(".content-toc-item");
      if (!(item instanceof HTMLElement)) return null;

      return { item, link, heading };
    })
    .filter((entry): entry is HeadingEntry => entry !== null);

  if (headingEntries.length === 0) return;

  const visibleHeadingIds = new Set<string>();
  let activeEntry: HeadingEntry | null = null;
  let lastScrollY = window.scrollY;
  let manualTocScrollUntil = 0;
  const hasTocProgress = tocProgress instanceof HTMLElement;

  const requestSyncTocProgress = () => {
    if (!hasTocProgress || progressFrame > 0) return;

    progressFrame = window.requestAnimationFrame(() => {
      progressFrame = 0;
      syncTocProgress();
    });
  };

  const getTocScrollContainer = () => {
    const tocListStyle = window.getComputedStyle(tocList);
    const overflowY = tocListStyle.overflowY || tocListStyle.overflow;
    return overflowY === "auto" || overflowY === "scroll" ? tocList : toc;
  };

  const markManualTocScroll = () => {
    manualTocScrollUntil =
      window.performance.now() + MANUAL_TOC_SCROLL_SETTLE_MS;
  };

  const isManualTocScrollSettling = () =>
    window.performance.now() < manualTocScrollUntil;

  const centerActiveLink = (
    entry: HeadingEntry,
    behavior: ScrollBehavior = "auto",
    force = false,
  ) => {
    if (!force && isManualTocScrollSettling()) return;

    const tocScrollContainer = getTocScrollContainer();
    const itemTopInToc = entry.item.offsetTop;
    const centeredTocTop =
      itemTopInToc -
      (tocScrollContainer.clientHeight - entry.item.offsetHeight) / 2;
    const maxTocScrollTop = Math.max(
      0,
      tocScrollContainer.scrollHeight - tocScrollContainer.clientHeight,
    );
    const nextTocScrollTop = Math.min(
      Math.max(0, centeredTocTop),
      maxTocScrollTop,
    );

    if (Math.abs(tocScrollContainer.scrollTop - nextTocScrollTop) < 1) return;

    tocScrollContainer.scrollTo({
      top: nextTocScrollTop,
      behavior,
    });
  };

  const clampProgressPosition = (value: number, max: number) =>
    Math.min(Math.max(0, value), max);

  let headingOffsets: Array<{ top: number; bottom: number }> | null = null;
  let cachedViewportHeight = window.innerHeight;
  let lastRangeFirst: HeadingEntry | undefined;
  let lastRangeLast: HeadingEntry | undefined;
  let lastTocScrollTop = Number.NaN;

  const invalidateLayoutCache = () => {
    headingOffsets = null;
    lastRangeFirst = undefined;
    lastRangeLast = undefined;
    lastTocScrollTop = Number.NaN;
  };

  const refreshHeadingOffsets = () => {
    const scrollY = window.scrollY;
    cachedViewportHeight = window.innerHeight;
    headingOffsets = headingEntries.map((entry) => {
      const rect = entry.heading.getBoundingClientRect();
      return {
        top: scrollY + rect.top,
        bottom: scrollY + rect.bottom,
      };
    });
  };

  const getViewportHeadingIndices = () => {
    if (!headingOffsets) {
      refreshHeadingOffsets();
    }
    const scrollY = window.scrollY;
    const viewportBottom = scrollY + cachedViewportHeight;
    const indices: number[] = [];
    for (let index = 0; index < headingOffsets!.length; index += 1) {
      const bounds = headingOffsets![index];
      if (bounds.bottom >= scrollY && bounds.top <= viewportBottom) {
        indices.push(index);
      }
    }
    return indices;
  };

  const getProgressIndices = () => {
    const viewportIndices = getViewportHeadingIndices();
    if (viewportIndices.length > 0) return viewportIndices;

    const activeIndex = activeEntry ? headingEntries.indexOf(activeEntry) : -1;
    return [activeIndex >= 0 ? activeIndex : 0];
  };

  let lastProgressTop = "";
  let lastProgressHeight = "";
  let lastProgressOpacity = "";
  let lastHighlightTop = "";
  let lastHighlightHeight = "";
  let lastHighlightOpacity = "";

  const syncTocProgress = () => {
    if (!hasTocProgress) return;

    const indices = getProgressIndices();
    const firstEntry = headingEntries[indices[0]];
    const lastEntry = headingEntries[indices[indices.length - 1]];

    if (!firstEntry || !lastEntry) {
      lastRangeFirst = undefined;
      lastRangeLast = undefined;
      if (lastProgressOpacity !== "0") {
        lastProgressOpacity = "0";
        tocProgress.style.setProperty("--content-toc-progress-opacity", "0");
      }
      if (tocHighlight instanceof HTMLElement && lastHighlightOpacity !== "0") {
        lastHighlightOpacity = "0";
        tocHighlight.style.setProperty("--content-toc-highlight-opacity", "0");
      }
      return;
    }

    const currentTocScrollTop = tocList.scrollTop;
    if (
      firstEntry === lastRangeFirst &&
      lastEntry === lastRangeLast &&
      currentTocScrollTop === lastTocScrollTop
    ) {
      return;
    }
    lastRangeFirst = firstEntry;
    lastRangeLast = lastEntry;
    lastTocScrollTop = currentTocScrollTop;

    const listRect = tocList.getBoundingClientRect();
    const firstRect = firstEntry.item.getBoundingClientRect();
    const lastRect = lastEntry.item.getBoundingClientRect();
    const listHeight = tocList.clientHeight;
    const rawTop = firstRect.top - listRect.top;
    const rawBottom = lastRect.bottom - listRect.top;
    const maxTop = Math.max(0, listHeight - 8);
    const top = clampProgressPosition(rawTop, maxTop);
    const bottom = clampProgressPosition(rawBottom, listHeight);
    const fallbackHeight = Math.max(8, firstEntry.item.offsetHeight);
    const height =
      bottom > top
        ? Math.max(8, bottom - top)
        : Math.min(fallbackHeight, Math.max(0, listHeight - top));

    const nextProgressTop = `${top}px`;
    const nextProgressHeight = `${Math.max(0, height)}px`;
    if (nextProgressTop !== lastProgressTop) {
      lastProgressTop = nextProgressTop;
      tocProgress.style.setProperty(
        "--content-toc-progress-top",
        nextProgressTop,
      );
    }
    if (nextProgressHeight !== lastProgressHeight) {
      lastProgressHeight = nextProgressHeight;
      tocProgress.style.setProperty(
        "--content-toc-progress-height",
        nextProgressHeight,
      );
    }
    if (lastProgressOpacity !== "1") {
      lastProgressOpacity = "1";
      tocProgress.style.setProperty("--content-toc-progress-opacity", "1");
    }

    if (tocHighlight instanceof HTMLElement) {
      const highlightTop = clampProgressPosition(rawTop - 6, maxTop);
      const highlightBottom = clampProgressPosition(rawBottom + 6, listHeight);
      const nextHighlightTop = `${highlightTop}px`;
      const nextHighlightHeight = `${Math.max(0, highlightBottom - highlightTop)}px`;
      if (nextHighlightTop !== lastHighlightTop) {
        lastHighlightTop = nextHighlightTop;
        tocHighlight.style.setProperty(
          "--content-toc-highlight-top",
          nextHighlightTop,
        );
      }
      if (nextHighlightHeight !== lastHighlightHeight) {
        lastHighlightHeight = nextHighlightHeight;
        tocHighlight.style.setProperty(
          "--content-toc-highlight-height",
          nextHighlightHeight,
        );
      }
      if (lastHighlightOpacity !== "1") {
        lastHighlightOpacity = "1";
        tocHighlight.style.setProperty("--content-toc-highlight-opacity", "1");
      }
    }
  };

  const setActiveEntry = (
    nextEntry: HeadingEntry,
    behavior: ScrollBehavior = "auto",
    forceCenter = false,
  ) => {
    if (activeEntry === nextEntry) return;

    activeEntry = nextEntry;

    headingEntries.forEach((entry) => {
      const isActive = entry === nextEntry;
      entry.link.classList.toggle("is-active", isActive);

      if (isActive) {
        entry.link.setAttribute("aria-current", "location");
      } else {
        entry.link.removeAttribute("aria-current");
      }
    });

    centerActiveLink(nextEntry, behavior, forceCenter);
    requestSyncTocProgress();
  };

  const getVisibleIndices = () => {
    return headingEntries.reduce<number[]>((indices, entry, index) => {
      if (visibleHeadingIds.has(entry.heading.id)) {
        indices.push(index);
      }

      return indices;
    }, []);
  };

  const syncActiveEntryFromVisibility = () => {
    const scrollingDown = window.scrollY >= lastScrollY;
    lastScrollY = window.scrollY;

    const visibleIndices = getVisibleIndices();
    if (visibleIndices.length > 0) {
      const nextIndex = scrollingDown
        ? visibleIndices[visibleIndices.length - 1]
        : visibleIndices[0];
      setActiveEntry(headingEntries[nextIndex]);
      requestSyncTocProgress();
      return;
    }

    if (window.scrollY <= PAGE_EDGE_THRESHOLD) {
      setActiveEntry(headingEntries[0]);
      requestSyncTocProgress();
      return;
    }

    const pageBottom = window.scrollY + window.innerHeight;
    const documentBottom = document.documentElement.scrollHeight;
    if (pageBottom >= documentBottom - PAGE_EDGE_THRESHOLD) {
      setActiveEntry(headingEntries[headingEntries.length - 1]);
      requestSyncTocProgress();
      return;
    }

    requestSyncTocProgress();
  };

  const processObservedEntries = (entries: IntersectionObserverEntry[]) => {
    entries.forEach((entry) => {
      const target = entry.target;
      if (!(target instanceof HTMLElement) || !target.id) return;

      if (entry.isIntersecting) {
        visibleHeadingIds.add(target.id);
      } else {
        visibleHeadingIds.delete(target.id);
      }
    });
  };

  const tocObserver = new IntersectionObserver(
    (entries) => {
      processObservedEntries(entries);
      syncActiveEntryFromVisibility();
    },
    {
      rootMargin: ACTIVE_HEADING_ROOT_MARGIN,
      threshold: 0,
    },
  );
  observer = tocObserver;

  headingEntries.forEach((entry) => {
    tocObserver.observe(entry.heading);
  });

  const rawHash = window.location.hash.replace(/^#/, "");
  let initialHash = rawHash;
  try {
    initialHash = decodeURIComponent(rawHash);
  } catch {
    // Malformed percent sequences (e.g. "#%") keep the raw hash instead
    // of aborting the whole TOC initialization.
  }
  const initialEntry =
    headingEntries.find((entry) => entry.heading.id === initialHash) ??
    headingEntries[0];
  setActiveEntry(initialEntry, "auto", true);

  headingEntries.forEach((entry) => {
    entry.link.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        entry.heading.scrollIntoView({
          behavior: motionMedia.matches ? "auto" : "smooth",
          block: "start",
        });

        if (history.replaceState) {
          history.replaceState(history.state, "", `#${entry.heading.id}`);
        }

        setActiveEntry(entry, "auto", true);
      },
      { signal: controller.signal },
    );
  });

  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      invalidateLayoutCache();
      requestSyncTocProgress();
    });
    resizeObserver.observe(contentPage);
    resizeObserver.observe(tocList);
  }

  contentPage.addEventListener(
    "toggle",
    () => {
      invalidateLayoutCache();
      requestSyncTocProgress();
    },
    { capture: true, signal: controller.signal },
  );

  window.addEventListener(
    "resize",
    () => {
      invalidateLayoutCache();
      if (activeEntry) centerActiveLink(activeEntry);
      requestSyncTocProgress();
    },
    { passive: true, signal: controller.signal },
  );

  window.addEventListener("scroll", requestSyncTocProgress, {
    passive: true,
    signal: controller.signal,
  });

  if ("onscrollend" in window) {
    window.addEventListener(
      "scrollend",
      () => {
        invalidateLayoutCache();
        requestSyncTocProgress();
      },
      { passive: true, signal: controller.signal },
    );
  }

  tocList.addEventListener("scroll", requestSyncTocProgress, {
    passive: true,
    signal: controller.signal,
  });

  tocList.addEventListener("wheel", markManualTocScroll, {
    passive: true,
    signal: controller.signal,
  });

  tocList.addEventListener("touchstart", markManualTocScroll, {
    passive: true,
    signal: controller.signal,
  });

  tocList.addEventListener("touchmove", markManualTocScroll, {
    passive: true,
    signal: controller.signal,
  });

  tocList.addEventListener("pointerdown", markManualTocScroll, {
    passive: true,
    signal: controller.signal,
  });

  window.addEventListener(
    "load",
    () => {
      invalidateLayoutCache();
      processObservedEntries(tocObserver.takeRecords());
      syncActiveEntryFromVisibility();
      requestSyncTocProgress();
    },
    { once: true, signal: controller.signal },
  );

  processObservedEntries(tocObserver.takeRecords());
  syncActiveEntryFromVisibility();
  requestSyncTocProgress();
}
