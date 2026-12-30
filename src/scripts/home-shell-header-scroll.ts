type HeaderScrollWindow = Window & {
  __homeShellHeaderScrollCleanup?: () => void;
};

export function initHomeShellHeaderScroll() {
  const browserWindow = window as HeaderScrollWindow;
  browserWindow.__homeShellHeaderScrollCleanup?.();

  const header = document.querySelector(".home-header");
  if (!(header instanceof HTMLElement)) return;

  const controller = new AbortController();
  const { signal } = controller;
  const mobileMenu = header.querySelector<HTMLDetailsElement>(
    "[data-home-shell-mobile-nav]",
  );
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const revealAtTop = 24;
  const fadeDistance = 48;
  const shiftDistance = 6;
  let previousY = Math.max(0, window.scrollY);
  let hiddenDistance = 0;
  let floating = false;
  let frame = 0;
  let lastProgress = Number.NaN;
  let lastHidden = "";
  let lastFloating = "";
  let focusInsideHeader = false;
  let cachedMaxY = Math.max(
    0,
    document.documentElement.scrollHeight - window.innerHeight,
  );

  const refreshMaxY = () => {
    cachedMaxY = Math.max(
      0,
      document.documentElement.scrollHeight - window.innerHeight,
    );
  };

  const sync = () => {
    frame = 0;
    const rawY = window.scrollY;
    if (rawY > cachedMaxY) {
      refreshMaxY();
    }
    const y = Math.max(0, Math.min(rawY, cachedMaxY));
    const delta =
      Math.max(0, y - revealAtTop) - Math.max(0, previousY - revealAtTop);
    previousY = y;

    const keepVisible =
      reducedMotion.matches ||
      mobileMenu?.open ||
      (focusInsideHeader && Boolean(header.querySelector(":focus-visible")));

    if (y <= revealAtTop) {
      floating = false;
    } else if (delta < 0 || keepVisible) {
      floating = true;
    }

    if (y <= revealAtTop || keepVisible || delta < 0) {
      hiddenDistance = 0;
    } else {
      hiddenDistance = Math.max(
        0,
        Math.min(fadeDistance, hiddenDistance + delta),
      );
    }

    const progress = hiddenDistance / fadeDistance;
    if (progress !== lastProgress) {
      lastProgress = progress;
      header.style.setProperty(
        "--header-shift",
        `${-progress * shiftDistance}px`,
      );
      header.style.setProperty("--header-opacity", `${1 - progress}`);
    }
    const hiddenValue = String(progress === 1);
    if (hiddenValue !== lastHidden) {
      lastHidden = hiddenValue;
      header.dataset.scrollHidden = hiddenValue;
    }
    const floatingValue = String(floating);
    if (floatingValue !== lastFloating) {
      lastFloating = floatingValue;
      header.dataset.floating = floatingValue;
    }
  };

  const schedule = () => {
    if (!frame) frame = window.requestAnimationFrame(sync);
  };
  const onResize = () => {
    refreshMaxY();
    schedule();
  };
  let resizeObserver: ResizeObserver | undefined;
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(refreshMaxY);
    resizeObserver.observe(document.documentElement);
  }
  sync();
  window.addEventListener("scroll", schedule, { passive: true, signal });
  window.addEventListener("resize", onResize, { passive: true, signal });
  header.addEventListener(
    "focusin",
    () => {
      focusInsideHeader = true;
      schedule();
    },
    { signal },
  );
  header.addEventListener(
    "focusout",
    (event) => {
      const next = (event as FocusEvent).relatedTarget;
      focusInsideHeader = Boolean(
        next &&
        typeof header.contains === "function" &&
        header.contains(next as Node),
      );
      schedule();
    },
    { signal },
  );
  mobileMenu?.addEventListener("toggle", schedule, { signal });
  reducedMotion.addEventListener("change", schedule, { signal });

  browserWindow.__homeShellHeaderScrollCleanup = () => {
    controller.abort();
    resizeObserver?.disconnect();
    window.cancelAnimationFrame(frame);
    header.style.removeProperty("--header-shift");
    header.style.removeProperty("--header-opacity");
    delete header.dataset.scrollHidden;
    delete header.dataset.floating;
  };
}
