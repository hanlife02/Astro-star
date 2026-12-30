type ScrollRevealWindow = Window & {
  __homeShellScrollRevealCleanup?: () => void;
};

// Reveal prose blocks as units; never split text, list items or interactive widgets.
const REVEAL_SELECTOR = [
  ".home-latest-sequence > .latest-articles-panel",
  ".home-activity-title",
  ".archive-activity-heatmap",
  ".home-profile-metric",
  ".collection-page-header",
  ".content-page-header",
  ".collection-archive-year",
  ".collection-archive-item",
  ".moment-card",
  ".app-panel-item:not([data-friend-link-card])",
  ".friend-feed-item",
  ".link-owner-info",
  ".article-action-card",
  ".article-neighbors",
  ".article-comments",
  ".home-footer",
  ":is(.content-page-body, .article-reading-paper) > :is(h1, h2, h3, h4, h5, h6, p, ul, ol, blockquote, pre, figure, table, details, .content-code-block, .content-repo-card)",
].join(", ");

function sortRevealElements(raw: HTMLElement[]): {
  elements: HTMLElement[];
  reordered: boolean;
} {
  const orderedIndices: number[] = [];
  const orderedCards: Array<{ el: HTMLElement; order: number; idx: number }> =
    [];

  raw.forEach((el, idx) => {
    const rawOrder = el.dataset?.momentOrder;
    if (rawOrder !== undefined && rawOrder !== "") {
      const parsed = Number.parseInt(rawOrder, 10);
      if (Number.isFinite(parsed)) {
        orderedIndices.push(idx);
        orderedCards.push({ el, order: parsed, idx });
      }
    }
  });

  if (orderedCards.length <= 1) return { elements: raw, reordered: false };

  orderedCards.sort((a, b) => a.order - b.order || a.idx - b.idx);
  const copy = [...raw];
  orderedIndices.forEach((slotIdx, i) => {
    copy[slotIdx] = orderedCards[i].el;
  });
  return { elements: copy, reordered: true };
}

const STAGGER_STEP_MS = 60;
const MAX_VIEWPORT_STAGGER_MS = 360;
const DEFAULT_REVEAL_DURATION_MS = 500;
const TITLE_REVEAL_DURATION_MS = 600;
const TIMELINE_REVEAL_DURATION_MS = 1600;
const OBSERVER_INSET_RATIO = 0.12;
const FAST_SCROLL_CHECK_RATIO = 0.25;
const SCROLL_SETTLE_MS = 90;

type EnteredTiming = {
  createdAt: number;
  startAt: number;
  endAt: number;
};

function getRevealDurationMs(element: HTMLElement): number {
  if (element.dataset.scrollRevealKind === "timeline") {
    return TIMELINE_REVEAL_DURATION_MS;
  }
  if (element.matches?.(".home-activity-title")) {
    return TITLE_REVEAL_DURATION_MS;
  }
  return DEFAULT_REVEAL_DURATION_MS;
}

export function initHomeShellScrollReveal() {
  const browserWindow = window as ScrollRevealWindow;
  browserWindow.__homeShellScrollRevealCleanup?.();

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (motion.matches || !("IntersectionObserver" in window)) return;

  const controller = new AbortController();
  const { signal } = controller;
  const pending = new Set<HTMLElement>();
  const entered = new Map<HTMLElement, EnteredTiming>();
  const initialViewport: HTMLElement[] = [];
  let frame = 0;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSyncedScrollY = window.scrollY;
  let cachedScrollHeight = document.documentElement.scrollHeight;
  const { elements, reordered } = sortRevealElements(
    Array.from(document.querySelectorAll<HTMLElement>(REVEAL_SELECTOR)),
  );

  const clearSettleTimer = () => {
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer);
      settleTimer = undefined;
    }
  };

  const observer = new IntersectionObserver(
    (entries) => {
      const targets: HTMLElement[] = [];
      const boundsByElement = new Map<HTMLElement, DOMRectReadOnly>();
      for (const entry of entries) {
        if (!entry.isIntersecting || !(entry.target instanceof HTMLElement)) {
          continue;
        }
        targets.push(entry.target);
        if (entry.boundingClientRect) {
          boundsByElement.set(entry.target, entry.boundingClientRect);
        }
      }
      if (targets.length > 0) {
        revealBatch(targets, boundsByElement);
      }
    },
    { rootMargin: "-12% 0px", threshold: 0 },
  );

  function revealVisible(element: HTMLElement) {
    if (pending.delete(element)) {
      observer.unobserve(element);
    }
    entered.delete(element);
    element.style.removeProperty("--scroll-reveal-delay");
    element.dataset.scrollReveal = "visible";
  }

  function revealBatch(
    targets: HTMLElement[],
    precomputedBounds?: Map<HTMLElement, DOMRectReadOnly>,
  ) {
    const targetSet = new Set(targets);
    const lastTarget = elements.reduce(
      (last, element, index) =>
        targetSet.has(element) && pending.has(element) ? index : last,
      -1,
    );
    const candidatePending =
      lastTarget >= 0
        ? elements
            .slice(0, lastTarget + 1)
            .filter((element) => pending.has(element))
        : [];

    const now = window.performance.now();
    // Prune animations that have already finished before touching layout.
    for (const [element, timing] of entered) {
      if (now >= timing.endAt) {
        entered.delete(element);
      }
    }

    if (candidatePending.length === 0 && entered.size === 0) return;

    const boundsByElement =
      precomputedBounds ?? new Map<HTMLElement, DOMRectReadOnly>();
    const readBounds = (element: HTMLElement) => {
      let bounds = boundsByElement.get(element);
      if (!bounds) {
        bounds = element.getBoundingClientRect();
        boundsByElement.set(element, bounds);
      }
      return bounds;
    };

    // Batch any needed DOM geometry reads before style or dataset writes.
    for (const element of entered.keys()) {
      readBounds(element);
    }
    for (const element of candidatePending) {
      if (element.dataset.friendFeedHidden !== "true") {
        readBounds(element);
      }
    }

    let lastStartedOnScreenAt = Number.NEGATIVE_INFINITY;
    const waitingOnScreen: Array<{
      element: HTMLElement;
      timing: EnteredTiming;
    }> = [];
    let releasedQueueSlot = false;

    for (const [element, timing] of entered) {
      if (readBounds(element).bottom <= 0) {
        if (timing.startAt + STAGGER_STEP_MS > now) {
          releasedQueueSlot = true;
        }
        revealVisible(element);
        continue;
      }
      if (timing.startAt <= now) {
        lastStartedOnScreenAt = Math.max(lastStartedOnScreenAt, timing.startAt);
      } else {
        waitingOnScreen.push({ element, timing });
      }
    }

    // Content already scrolled past above the viewport (or collapsed feed rows)
    // displays directly without consuming stagger slots; blocks inside the
    // current viewport continue the progressive reveal sequence.
    const enteringNow: HTMLElement[] = [];
    for (const element of candidatePending) {
      if (
        element.dataset.friendFeedHidden === "true" ||
        readBounds(element).bottom <= 0
      ) {
        revealVisible(element);
        continue;
      }
      pending.delete(element);
      observer.unobserve(element);
      enteringNow.push(element);
    }

    const queueLength = waitingOnScreen.length + enteringNow.length;
    if (queueLength === 0) return;

    const intervals = Math.max(0, queueLength - 1);
    const fitsDefaultStep =
      intervals * STAGGER_STEP_MS <= MAX_VIEWPORT_STAGGER_MS;
    const firstStep = fitsDefaultStep
      ? STAGGER_STEP_MS
      : Math.round(MAX_VIEWPORT_STAGGER_MS / intervals);
    const anchorAt = Math.max(now, lastStartedOnScreenAt + firstStep);
    const offsetAt = (index: number) =>
      fitsDefaultStep
        ? index * STAGGER_STEP_MS
        : Math.round((index * MAX_VIEWPORT_STAGGER_MS) / intervals);

    // Only rewrite --scroll-reveal-delay on waiting in-viewport elements when
    // scrolled-past blocks left a real stall gap (>= STAGGER_STEP_MS) or when
    // compressing an oversized batch, avoiding compositor re-sync stutter.
    const hasStallGap =
      releasedQueueSlot &&
      waitingOnScreen.length > 0 &&
      waitingOnScreen[0].timing.startAt - anchorAt >= STAGGER_STEP_MS;
    const needsCompression =
      !fitsDefaultStep && waitingOnScreen.length > 0 && enteringNow.length > 0;

    if (hasStallGap || needsCompression) {
      waitingOnScreen.forEach(({ element, timing }, index) => {
        const startAt = anchorAt + offsetAt(index);
        if (startAt < timing.startAt) {
          const duration = timing.endAt - timing.startAt;
          timing.startAt = startAt;
          timing.endAt = startAt + duration;
          element.style.setProperty(
            "--scroll-reveal-delay",
            `${(startAt - timing.createdAt) / 1000}s`,
          );
        }
      });
    }

    if (enteringNow.length === 0) return;

    const lastWaitingStartAt =
      waitingOnScreen.length > 0
        ? waitingOnScreen[waitingOnScreen.length - 1].timing.startAt
        : Number.NEGATIVE_INFINITY;
    const enterAnchorAt =
      hasStallGap || needsCompression
        ? anchorAt + offsetAt(waitingOnScreen.length)
        : Math.max(anchorAt, lastWaitingStartAt + firstStep);
    const enterIntervals = Math.max(0, enteringNow.length - 1);
    const enterSpanBudget = Math.max(
      0,
      MAX_VIEWPORT_STAGGER_MS - Math.max(0, enterAnchorAt - now),
    );
    const enterFitsDefault =
      enterIntervals * STAGGER_STEP_MS <= enterSpanBudget;

    enteringNow.forEach((element, index) => {
      const offset = enterFitsDefault
        ? index * STAGGER_STEP_MS
        : enterIntervals > 0
          ? Math.round((index * enterSpanBudget) / enterIntervals)
          : 0;
      const startAt = enterAnchorAt + offset;
      const duration = getRevealDurationMs(element);
      element.style.setProperty(
        "--scroll-reveal-delay",
        `${(startAt - now) / 1000}s`,
      );
      element.dataset.scrollReveal = "entered";
      entered.set(element, {
        createdAt: now,
        startAt,
        endAt: startAt + duration,
      });
    });
  }

  elements.forEach((element) => {
    // Do not animate a block twice through both its parent and itself.
    if (element.parentElement?.closest("[data-scroll-reveal]")) return;
    if (element.closest("[data-waline], .content-toc, .home-header")) return;
    // More posts owns the expansion animation; initially folded rows never
    // participate in the page entrance or delay the application section.
    if (element.dataset.friendFeedHidden === "true") return;

    if (element.matches(".archive-activity-heatmap")) {
      element.dataset.scrollRevealKind = "timeline";
      element
        .querySelectorAll<HTMLElement>(
          ".archive-activity-timeline-bucket, .archive-activity-timeline-month, .archive-activity-timeline-year",
        )
        .forEach((node) => {
          const x =
            Number.parseFloat(
              node.style.getPropertyValue("--archive-activity-x"),
            ) || 0;
          node.style.setProperty(
            "--scroll-reveal-node-delay",
            `${0.7 + x * 0.005}s`,
          );
        });
    }

    const bounds = element.getBoundingClientRect();
    // Keep content above a restored scroll position readable, but animate the
    // entire initial viewport, including its edges outside the observer inset.
    if (bounds.bottom <= 0) {
      element.dataset.scrollReveal = "visible";
      return;
    }
    element.dataset.scrollReveal = "pending";
    pending.add(element);
    if (bounds.top < window.innerHeight) initialViewport.push(element);
    else observer.observe(element);
  });

  const revealTarget = (target: Element) => {
    for (const element of elements) {
      if (element === target || element.contains(target)) {
        revealVisible(element);
      }
    }
  };
  const revealAllVisible = () => {
    [...pending, ...entered.keys()].forEach(revealVisible);
  };
  const revealHash = () => {
    if (!window.location.hash) return;
    let id: string;
    try {
      id = decodeURIComponent(window.location.hash.slice(1));
    } catch {
      return;
    }
    const target = document.getElementById(id);
    if (target) revealTarget(target);
  };

  document.addEventListener(
    "focusin",
    (event) => {
      if (event.target instanceof Element) revealTarget(event.target);
    },
    { signal },
  );
  window.addEventListener("hashchange", revealHash, { signal });
  const supportsScrollEnd = "onscrollend" in window;
  let resizeObserver: ResizeObserver | undefined;
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      cachedScrollHeight = document.documentElement.scrollHeight;
    });
    resizeObserver.observe(document.documentElement);
  }

  // Avoid per-frame full-page layout scans on gentle scrolling; run geometry
  // checks only on fast scroll jumps, near document end, or once scroll ends.
  const runScrollSync = (force: boolean) => {
    if (!pending.size && !entered.size) return;

    const scrollY = window.scrollY;
    const viewportHeight = window.innerHeight;
    const deltaY = scrollY - lastSyncedScrollY;
    const nearBottom = scrollY + viewportHeight >= cachedScrollHeight - 64;
    const jumpedFast = deltaY >= viewportHeight * FAST_SCROLL_CHECK_RATIO;

    if (!force && !nearBottom && !jumpedFast) {
      if (!supportsScrollEnd) {
        clearSettleTimer();
        settleTimer = setTimeout(() => {
          settleTimer = undefined;
          if (!signal.aborted) runScrollSync(true);
        }, SCROLL_SETTLE_MS);
      }
      return;
    }

    clearSettleTimer();
    lastSyncedScrollY = scrollY;
    cachedScrollHeight = document.documentElement.scrollHeight;

    const topInset = viewportHeight * OBSERVER_INSET_RATIO;
    const atDocumentEnd = scrollY + viewportHeight >= cachedScrollHeight - 2;
    const boundsByElement = new Map<HTMLElement, DOMRectReadOnly>();
    const caughtTargets: HTMLElement[] = [];

    for (const element of pending) {
      if (element.dataset.friendFeedHidden === "true") continue;
      const bounds = element.getBoundingClientRect();
      boundsByElement.set(element, bounds);
      if (atDocumentEnd) {
        if (bounds.top < viewportHeight) {
          caughtTargets.push(element);
        }
      } else if (bounds.bottom <= topInset) {
        caughtTargets.push(element);
      } else if (!reordered && bounds.top >= viewportHeight) {
        break;
      }
    }

    revealBatch(caughtTargets, boundsByElement);
  };

  window.addEventListener(
    "scroll",
    () => {
      if (frame || (!pending.size && !entered.size)) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        runScrollSync(false);
      });
    },
    { passive: true, signal },
  );
  if (supportsScrollEnd) {
    window.addEventListener(
      "scrollend",
      () => {
        runScrollSync(true);
      },
      { passive: true, signal },
    );
  }
  window.addEventListener(
    "resize",
    () => {
      cachedScrollHeight = document.documentElement.scrollHeight;
    },
    { passive: true, signal },
  );
  window.addEventListener("beforeprint", revealAllVisible, { signal });
  motion.addEventListener(
    "change",
    () => {
      if (motion.matches) revealAllVisible();
    },
    { signal },
  );
  revealHash();
  revealBatch(initialViewport);

  browserWindow.__homeShellScrollRevealCleanup = () => {
    observer.disconnect();
    resizeObserver?.disconnect();
    window.cancelAnimationFrame(frame);
    clearSettleTimer();
    controller.abort();
    elements.forEach((element) => {
      delete element.dataset.scrollReveal;
      delete element.dataset.scrollRevealKind;
      element.style.removeProperty("--scroll-reveal-delay");
      element
        .querySelectorAll<HTMLElement>("[style*='--scroll-reveal-node-delay']")
        .forEach((node) => {
          node.style.removeProperty("--scroll-reveal-node-delay");
        });
    });
    pending.clear();
    entered.clear();
    browserWindow.__homeShellScrollRevealCleanup = undefined;
  };
}
