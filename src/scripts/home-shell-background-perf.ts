export type BackgroundPerfTier = {
  mobile: boolean;
  coarsePointer: boolean;
  lowPower: boolean;
};

export type AlphaPalette = {
  sample: (alpha: number) => string;
};

type NavigatorWithHints = Navigator & {
  deviceMemory?: number;
  connection?: {
    saveData?: boolean;
  };
};

const COMPACT_VIEWPORT_MEDIA_QUERY = "(max-width: 48rem)";
const COARSE_POINTER_MEDIA_QUERY = "(pointer: coarse)";
const NO_HOVER_MEDIA_QUERY = "(hover: none)";

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

export const queryRealMedia = (query: string): MediaQueryList | null => {
  if (typeof matchMedia !== "function") return null;
  const mql = matchMedia(query);
  // Real browser MediaQueryList instances always expose a non-empty media string;
  // unit test stubs only mock prefers-reduced-motion without populating .media.
  if (typeof mql?.media !== "string" || !mql.media) return null;
  return mql;
};

export const resolveBackgroundPerfTier = (): BackgroundPerfTier => {
  const compactMedia = queryRealMedia(COMPACT_VIEWPORT_MEDIA_QUERY);
  const coarseMedia = queryRealMedia(COARSE_POINTER_MEDIA_QUERY);
  const noHoverMedia = queryRealMedia(NO_HOVER_MEDIA_QUERY);

  const isRealBrowser =
    compactMedia !== null || coarseMedia !== null || noHoverMedia !== null;

  if (!isRealBrowser) {
    return {
      mobile: false,
      coarsePointer: false,
      lowPower: false,
    };
  }

  const mobile = Boolean(compactMedia?.matches);
  const coarsePointer = Boolean(coarseMedia?.matches || noHoverMedia?.matches);

  const nav =
    typeof navigator !== "undefined"
      ? (navigator as NavigatorWithHints)
      : undefined;
  const cores =
    typeof nav?.hardwareConcurrency === "number" &&
    Number.isFinite(nav.hardwareConcurrency)
      ? nav.hardwareConcurrency
      : 8;
  const memory =
    typeof nav?.deviceMemory === "number" && Number.isFinite(nav.deviceMemory)
      ? nav.deviceMemory
      : 8;
  const saveData = Boolean(nav?.connection?.saveData);
  const lowPower = saveData || cores <= 4 || memory <= 4;

  return { mobile, coarsePointer, lowPower };
};

export const computeCanvasScale = (
  width: number,
  height: number,
  tier: BackgroundPerfTier,
): number => {
  const rawDpr = Math.max(
    1,
    typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
  );
  const maxDpr = tier.lowPower
    ? 1
    : tier.mobile || tier.coarsePointer
      ? 1.25
      : 1.5;
  const maxPixels = tier.lowPower
    ? 1_200_000
    : tier.mobile || tier.coarsePointer
      ? 1_500_000
      : 2_600_000;
  const area = Math.max(1, width * height);
  const areaCap = Math.sqrt(maxPixels / area);
  const rawScale = clamp(Math.min(rawDpr, maxDpr, areaCap), 1, maxDpr);
  return Math.round(rawScale * 4) / 4;
};

export const ROOT_OBSERVER_ATTRIBUTE_FILTER = [
  "data-theme",
  "data-route-transitioning",
  "data-theme-transitioning",
  "class",
] as const;

export const isDocumentBackgroundSuspended = (
  extraSuspended?: () => boolean,
): boolean => {
  if (typeof document === "undefined") return false;
  if (document.visibilityState === "hidden") return true;
  const root = document.documentElement;
  const rootDataset = root?.dataset;
  if (
    rootDataset?.routeTransitioning === "true" ||
    rootDataset?.themeTransitioning !== undefined
  ) {
    return true;
  }
  const classList = root?.classList;
  if (
    typeof classList?.contains === "function" &&
    (classList.contains("moment-lightbox-open") ||
      classList.contains("content-image-lightbox-open"))
  ) {
    return true;
  }
  return Boolean(extraSuspended?.());
};

export const isTouchPointerEvent = (event: PointerEvent): boolean =>
  event.pointerType === "touch";

export const createAlphaPalette = (
  r: number,
  g: number,
  b: number,
  steps = 64,
): AlphaPalette => {
  const table = new Array<string>(steps + 1);
  for (let i = 0; i <= steps; i++) {
    const a = Number((i / steps).toFixed(3));
    table[i] = `rgba(${r}, ${g}, ${b}, ${a})`;
  }
  return {
    sample: (alpha: number) =>
      table[Math.round(clamp(alpha, 0, 1) * steps)] ?? table[0],
  };
};

export const createRadialGlowSprite = (
  r: number,
  g: number,
  b: number,
  size = 96,
  midStopAlpha = 0.34,
): HTMLCanvasElement | null => {
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function"
  ) {
    return null;
  }
  const offscreen = document.createElement("canvas");
  if (!(offscreen instanceof HTMLCanvasElement)) return null;
  offscreen.width = size;
  offscreen.height = size;
  const offCtx = offscreen.getContext("2d", { alpha: true });
  if (!offCtx || typeof offCtx.createRadialGradient !== "function") return null;

  const half = size * 0.5;
  const grad = offCtx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 1)`);
  if (midStopAlpha > 0) {
    grad.addColorStop(0.45, `rgba(${r}, ${g}, ${b}, ${midStopAlpha})`);
  }
  grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
  offCtx.fillStyle = grad;
  offCtx.fillRect(0, 0, size, size);
  return offscreen;
};

export const createResizeScheduler = (
  onResize: () => void,
  signal: AbortSignal,
  cooldownMs = 120,
) => {
  let lastRunAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  signal.addEventListener("abort", clearTimer, { once: true });

  return () => {
    const now =
      typeof performance !== "undefined" &&
      typeof performance.now === "function"
        ? performance.now()
        : Date.now();
    const elapsed = now - lastRunAt;
    if (elapsed >= cooldownMs) {
      clearTimer();
      lastRunAt = now;
      onResize();
      return;
    }

    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (signal.aborted) return;
      lastRunAt =
        typeof performance !== "undefined" &&
        typeof performance.now === "function"
          ? performance.now()
          : Date.now();
      onResize();
    }, cooldownMs - elapsed);
  };
};

export const createScrollActivityTracker = (
  signal: AbortSignal,
  options?: {
    onScrollTick?: () => void;
    shouldTick?: () => boolean;
    settleMs?: number;
  },
) => {
  const settleMs = options?.settleMs ?? 140;
  const supportsScrollEnd =
    typeof window !== "undefined" && "onscrollend" in window;
  let scrolling = false;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let rafId = 0;

  const clearTimers = () => {
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer);
      settleTimer = undefined;
    }
    if (rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  signal.addEventListener("abort", clearTimers, { once: true });

  if (supportsScrollEnd) {
    window.addEventListener(
      "scrollend",
      () => {
        scrolling = false;
      },
      { passive: true, signal },
    );
  }

  const onScroll = () => {
    scrolling = true;
    if (!supportsScrollEnd) {
      if (settleTimer !== undefined) {
        clearTimeout(settleTimer);
      }
      settleTimer = setTimeout(() => {
        settleTimer = undefined;
        scrolling = false;
      }, settleMs);
    }

    if (
      options?.onScrollTick &&
      (!options.shouldTick || options.shouldTick()) &&
      !rafId &&
      typeof requestAnimationFrame === "function"
    ) {
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (!signal.aborted) options.onScrollTick?.();
      });
    }
  };

  return {
    onScroll,
    isScrolling: () => scrolling,
  };
};

export type FramePacer = {
  shouldDraw: (
    timestamp: number,
    interactive: boolean,
    scrolling: boolean,
  ) => {
    draw: boolean;
    dtScale: number;
  };
  recordDrawDuration: (durationMs: number) => void;
  reset: () => void;
  getDegradeLevel: () => 0 | 1 | 2;
};

export const createFramePacer = (
  getTier: () => BackgroundPerfTier,
  options?: {
    activeFps?: number;
    idleFps?: number;
    scrollFps?: number;
  },
): FramePacer => {
  const activeFps = options?.activeFps ?? 60;
  const idleFps = options?.idleFps ?? 30;
  const scrollFps = options?.scrollFps ?? 20;

  let lastDrawTimestamp = 0;
  let emaDrawMs = 0;
  let degradeLevel: 0 | 1 | 2 = 0;

  const resolveMinFrameMs = (interactive: boolean, scrolling: boolean) => {
    const tier = getTier();
    if (scrolling || degradeLevel >= 2) {
      return 1000 / Math.min(scrollFps, 20);
    }
    if (
      tier.lowPower ||
      tier.mobile ||
      tier.coarsePointer ||
      degradeLevel === 1
    ) {
      return 1000 / Math.min(idleFps, 30);
    }
    return 1000 / (interactive ? activeFps : idleFps);
  };

  return {
    shouldDraw(timestamp: number, interactive: boolean, scrolling: boolean) {
      // Synthetic timestamps (<= 0) in headless/unit tests always draw with 1x delta.
      if (timestamp <= 0) {
        return { draw: true, dtScale: 1 };
      }

      if (lastDrawTimestamp <= 0) {
        lastDrawTimestamp = timestamp;
        return { draw: true, dtScale: 1 };
      }

      const dt = timestamp - lastDrawTimestamp;
      const minFrameMs = resolveMinFrameMs(interactive, scrolling);
      // Allow 1ms jitter tolerance so 60Hz (16.667ms) vsync never skips frames.
      if (dt < minFrameMs - 1) {
        return { draw: false, dtScale: 0 };
      }

      lastDrawTimestamp = timestamp;
      return {
        draw: true,
        dtScale: clamp(dt / 16.667, 0.4, 3.2),
      };
    },
    recordDrawDuration(durationMs: number) {
      if (!Number.isFinite(durationMs) || durationMs < 0) return;
      emaDrawMs =
        emaDrawMs === 0 ? durationMs : emaDrawMs * 0.85 + durationMs * 0.15;
      if (emaDrawMs > 11) {
        degradeLevel = 2;
      } else if (emaDrawMs > 7) {
        degradeLevel = 1;
      } else if (emaDrawMs < 3.5 && degradeLevel > 0) {
        degradeLevel = 0;
      }
    },
    reset() {
      lastDrawTimestamp = 0;
    },
    getDegradeLevel: () => degradeLevel,
  };
};
