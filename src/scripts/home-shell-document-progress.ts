const DOCUMENT_PROGRESS_MIN_SCROLL_PX = 24;
const SCROLL_DIRECTION_DELTA_PX = 4;
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";

type HomeShellDocumentProgressWindow = Window & {
  __homeShellDocumentProgressCleanup?: () => void;
};

function clampProgress(value: number) {
  return Math.min(100, Math.max(0, value));
}

export function initHomeShellDocumentProgress() {
  const browserWindow = window as HomeShellDocumentProgressWindow;
  browserWindow.__homeShellDocumentProgressCleanup?.();

  const controller = new AbortController();
  let animationFrame = 0;
  let resizeObserver: ResizeObserver | undefined;

  const cleanup = () => {
    controller.abort();
    resizeObserver?.disconnect();
    if (animationFrame) {
      window.cancelAnimationFrame(animationFrame);
    }
  };
  browserWindow.__homeShellDocumentProgressCleanup = cleanup;

  const contentPage = document.querySelector(
    "[data-home-shell-content-page][data-document-navigation='true']",
  );
  const button = document.getElementById("document-progress-fab");
  const percent = button?.querySelector("[data-document-progress-percent]");
  const icon = button?.querySelector("[data-document-progress-icon]");
  const motionMedia = window.matchMedia(REDUCED_MOTION_MEDIA_QUERY);

  if (
    !(contentPage instanceof HTMLElement) ||
    !(button instanceof HTMLButtonElement) ||
    !(percent instanceof HTMLElement) ||
    !(icon instanceof HTMLElement)
  ) {
    if (button instanceof HTMLElement) {
      button.hidden = true;
    }
    return;
  }

  let lastScrollY = window.scrollY;
  let scrollDirection: "down" | "up" = "down";
  let lastProgress = -1;
  let lastVisible: boolean | null = null;
  let lastMode: "progress" | "top" | "" = "";
  let lastAriaLabel = "";
  let cachedViewportHeight = window.innerHeight;
  let cachedPageHeight = 0;
  let cachedContentTop = 0;
  let cachedContentScrollRange = 0;

  const refreshMetrics = () => {
    const scrollY = window.scrollY;
    cachedViewportHeight = window.innerHeight;
    cachedPageHeight = document.documentElement.scrollHeight;
    const contentRect = contentPage.getBoundingClientRect();
    cachedContentTop = scrollY + contentRect.top;
    cachedContentScrollRange = contentPage.offsetHeight - cachedViewportHeight;
  };

  const getDocumentProgress = (scrollY: number) => {
    const maxPageScroll = Math.max(0, cachedPageHeight - cachedViewportHeight);

    if (maxPageScroll <= 0) return 100;
    if (scrollY + cachedViewportHeight >= cachedPageHeight - 2) return 100;

    if (cachedContentScrollRange <= 0) {
      return clampProgress(Math.round((scrollY / maxPageScroll) * 100));
    }

    return clampProgress(
      Math.round(
        ((scrollY - cachedContentTop) / cachedContentScrollRange) * 100,
      ),
    );
  };

  const setMode = (mode: "progress" | "top") => {
    if (mode === lastMode) return;
    lastMode = mode;
    const showTopIcon = mode === "top";
    percent.hidden = showTopIcon;
    icon.hidden = !showTopIcon;
    button.dataset.documentProgressMode = mode;
  };

  const syncProgressButton = () => {
    animationFrame = 0;

    const scrollY = window.scrollY;
    const scrollDelta = scrollY - lastScrollY;
    if (Math.abs(scrollDelta) >= SCROLL_DIRECTION_DELTA_PX) {
      scrollDirection = scrollDelta > 0 ? "down" : "up";
      lastScrollY = scrollY;
    }

    const shouldShowButton = scrollY > DOCUMENT_PROGRESS_MIN_SCROLL_PX;
    if (shouldShowButton !== lastVisible) {
      lastVisible = shouldShowButton;
      button.hidden = !shouldShowButton;
    }

    if (!shouldShowButton) {
      setMode("progress");
      return;
    }

    const progress = getDocumentProgress(scrollY);
    if (progress !== lastProgress) {
      lastProgress = progress;
      percent.textContent = `${progress}%`;
    }

    setMode(scrollDirection === "up" ? "top" : "progress");
    const nextAriaLabel =
      scrollDirection === "up"
        ? "Back to top"
        : `Reading progress ${progress}%, back to top`;
    if (nextAriaLabel !== lastAriaLabel) {
      lastAriaLabel = nextAriaLabel;
      button.setAttribute("aria-label", nextAriaLabel);
    }
  };

  const scheduleSync = () => {
    if (animationFrame) return;
    animationFrame = window.requestAnimationFrame(syncProgressButton);
  };
  const onLayoutChange = () => {
    refreshMetrics();
    scheduleSync();
  };

  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(onLayoutChange);
    resizeObserver.observe(contentPage);
    resizeObserver.observe(document.documentElement);
  }

  button.addEventListener(
    "click",
    () => {
      window.scrollTo({
        top: 0,
        behavior: motionMedia.matches ? "auto" : "smooth",
      });
    },
    { signal: controller.signal },
  );
  window.addEventListener("scroll", scheduleSync, {
    passive: true,
    signal: controller.signal,
  });
  window.addEventListener("resize", onLayoutChange, {
    passive: true,
    signal: controller.signal,
  });
  window.addEventListener("load", onLayoutChange, {
    once: true,
    signal: controller.signal,
  });
  if ("onscrollend" in window) {
    window.addEventListener("scrollend", onLayoutChange, {
      passive: true,
      signal: controller.signal,
    });
  }

  refreshMetrics();
  syncProgressButton();
}
