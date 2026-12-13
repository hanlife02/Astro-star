import {
  ROOT_OBSERVER_ATTRIBUTE_FILTER,
  computeCanvasScale,
  createAlphaPalette,
  createFramePacer,
  createRadialGlowSprite,
  createResizeScheduler,
  createScrollActivityTracker,
  isDocumentBackgroundSuspended,
  isTouchPointerEvent,
  resolveBackgroundPerfTier,
  type AlphaPalette,
} from "./home-shell-background-perf";

type ContentBgInk = {
  r: number;
  g: number;
  b: number;
  isDark: boolean;
};

type DirtyRect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

type HomeShellContentBackgroundWindow = Window & {
  __homeShellContentBackgroundCleanup?: () => void;
};

const CONTENT_CANVAS_SELECTOR = ".content-bg__canvas";
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";
const IDLE_HOLD_FRAMES = 48; // ~0.8s after cursor stops before fading softly to 0% CPU sleep
const CROSS_BUCKET_COUNT = 5;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

const positiveMod = (value: number, divisor: number) =>
  ((value % divisor) + divisor) % divisor;

const parseHexRgb = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed.startsWith("#")) return null;
  const hex = trimmed.slice(1);
  if (hex.length === 3) {
    return {
      r: Number.parseInt(hex[0] + hex[0], 16),
      g: Number.parseInt(hex[1] + hex[1], 16),
      b: Number.parseInt(hex[2] + hex[2], 16),
    };
  }
  if (hex.length === 6) {
    return {
      r: Number.parseInt(hex.slice(0, 2), 16),
      g: Number.parseInt(hex.slice(2, 4), 16),
      b: Number.parseInt(hex.slice(4, 6), 16),
    };
  }
  return null;
};

const resolveInk = (canvas: HTMLCanvasElement): ContentBgInk => {
  const isDark = document.documentElement.dataset.theme === "dark";
  const target = canvas.parentElement ?? document.documentElement;
  const parsed = parseHexRgb(
    getComputedStyle(target).getPropertyValue("--content-bg-ink"),
  );
  if (parsed) return { ...parsed, isDark };
  return isDark
    ? { r: 240, g: 244, b: 252, isDark: true }
    : { r: 18, g: 22, b: 31, isDark: false };
};

export function cleanupHomeShellContentBackground() {
  const browserWindow = window as HomeShellContentBackgroundWindow;
  browserWindow.__homeShellContentBackgroundCleanup?.();
  browserWindow.__homeShellContentBackgroundCleanup = undefined;
}

export function initHomeShellContentBackground() {
  cleanupHomeShellContentBackground();

  const canvas = document.querySelector(CONTENT_CANVAS_SELECTOR);
  if (!(canvas instanceof HTMLCanvasElement)) return;

  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  const browserWindow = window as HomeShellContentBackgroundWindow;
  const container = canvas.parentElement;
  const reducedMedia = matchMedia(REDUCED_MOTION_MEDIA_QUERY);
  let prefersReduced = reducedMedia.matches;
  let perfTier = resolveBackgroundPerfTier();
  const controller = new AbortController();
  const supportsPath2D = typeof Path2D === "function";

  let ink = resolveInk(canvas);
  let inkPalette: AlphaPalette = createAlphaPalette(ink.r, ink.g, ink.b, 64);
  let glowSprite: HTMLCanvasElement | null = null;
  let glowSpriteReady = false;

  const ensureGlowSprite = () => {
    if (!glowSpriteReady) {
      glowSprite = createRadialGlowSprite(ink.r, ink.g, ink.b, 96, 0.3);
      glowSpriteReady = true;
    }
    return glowSprite;
  };

  const rebuildInkAssets = () => {
    ink = resolveInk(canvas);
    inkPalette = createAlphaPalette(ink.r, ink.g, ink.b, 64);
    glowSprite = null;
    glowSpriteReady = false;
  };

  const state: {
    w: number;
    h: number;
    scale: number;
    allocated: boolean;
    rectLeft: number;
    rectTop: number;
    grid: number;
    major: number;
    gridOriginX: number;
    majorOriginX: number;
    marginLineX: number;
    raf: number;
    idleCountdown: number;
    dirty: DirtyRect | null;
    cursor: {
      x: number;
      y: number;
      tx: number;
      ty: number;
      active: boolean;
      presence: number;
    };
  } = {
    w: 0,
    h: 0,
    scale: 1,
    allocated: false,
    rectLeft: 0,
    rectTop: 0,
    grid: 24,
    major: 120,
    gridOriginX: 0,
    majorOriginX: 0,
    marginLineX: 64,
    raf: 0,
    idleCountdown: 0,
    dirty: null,
    cursor: {
      x: -999,
      y: -999,
      tx: -999,
      ty: -999,
      active: false,
      presence: 0,
    },
  };

  const pacer = createFramePacer(() => perfTier, {
    activeFps: 60,
    idleFps: 60,
    scrollFps: 20,
  });

  const inkRgba = (alpha: number) => inkPalette.sample(alpha);

  const syncGridMetrics = () => {
    const target = container ?? document.documentElement;
    const styles = getComputedStyle(target);
    const parsedGrid = Number.parseFloat(
      styles.getPropertyValue("--content-bg-grid-size"),
    );
    const parsedMajor = Number.parseFloat(
      styles.getPropertyValue("--content-bg-grid-major-size"),
    );
    state.grid =
      Number.isFinite(parsedGrid) && parsedGrid >= 8 ? parsedGrid : 24;
    state.major =
      Number.isFinite(parsedMajor) && parsedMajor >= state.grid
        ? parsedMajor
        : state.grid * 5;

    // Match CSS `background-position: center top` exact pixel offsets
    state.gridOriginX = positiveMod((state.w - state.grid) * 0.5, state.grid);
    state.majorOriginX = positiveMod(
      (state.w - state.major) * 0.5,
      state.major,
    );

    const marginEl = container?.querySelector?.(".content-bg__margin-line");
    if (marginEl && typeof marginEl.getBoundingClientRect === "function") {
      const mRect = marginEl.getBoundingClientRect();
      state.marginLineX = mRect.left - state.rectLeft;
    } else {
      state.marginLineX = clamp(state.w * 0.1, 64, 136);
    }
  };

  const allocateBackingStore = () => {
    const backingW = Math.floor(state.w * state.scale);
    const backingH = Math.floor(state.h * state.scale);
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }
    ctx.setTransform(state.scale, 0, 0, state.scale, 0, 0);
    state.allocated = true;
    state.dirty = null;
  };

  const resize = (forceAllocate = false) => {
    perfTier = resolveBackgroundPerfTier();
    const rect = canvas.getBoundingClientRect();
    state.rectLeft = rect.left ?? 0;
    state.rectTop = rect.top ?? 0;
    state.w = Math.max(1, Math.floor(rect.width));
    state.h = Math.max(1, Math.floor(rect.height));
    state.scale = computeCanvasScale(state.w, state.h, perfTier);

    // On coarse/touch-only mobile devices, defer allocating a full-screen GPU texture
    // unless a fine pointer actually interacts with the page.
    if (forceAllocate || !perfTier.coarsePointer || state.allocated) {
      allocateBackingStore();
    } else {
      if (canvas.width !== 1 || canvas.height !== 1) {
        canvas.width = 1;
        canvas.height = 1;
      }
      state.dirty = null;
    }
    syncGridMetrics();
  };

  const drawGlow = (x: number, y: number, radius: number, alpha: number) => {
    if (alpha <= 0.004 || radius <= 0.5) return;
    const sprite = ensureGlowSprite();
    if (sprite && typeof ctx.drawImage === "function") {
      const prevAlpha = ctx.globalAlpha;
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
      ctx.globalAlpha = prevAlpha;
      return;
    }
    if (typeof ctx.createRadialGradient === "function") {
      const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
      glow.addColorStop(0, inkRgba(alpha));
      glow.addColorStop(1, inkRgba(0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const drawFourPointStar = (
    x: number,
    y: number,
    radius: number,
    alpha: number,
    withHalo: boolean,
  ) => {
    if (alpha <= 0.005) return;
    if (withHalo) {
      drawGlow(x, y, radius * 2.3, alpha * (ink.isDark ? 0.34 : 0.2));
    }

    const inset = radius * 0.15;
    ctx.fillStyle = inkRgba(alpha);
    ctx.beginPath();
    ctx.moveTo(x, y - radius);
    ctx.lineTo(x + inset, y - inset);
    ctx.lineTo(x + radius, y);
    ctx.lineTo(x + inset, y + inset);
    ctx.lineTo(x, y + radius);
    ctx.lineTo(x - inset, y + inset);
    ctx.lineTo(x - radius, y);
    ctx.lineTo(x - inset, y - inset);
    ctx.closePath();
    ctx.fill();
  };

  const clearPreviousRegion = (forceFull = false) => {
    if (forceFull || !state.dirty) {
      ctx.clearRect(0, 0, state.w, state.h);
      state.dirty = null;
      return;
    }
    ctx.clearRect(state.dirty.x, state.dirty.y, state.dirty.w, state.dirty.h);
    state.dirty = null;
  };

  const drawFrame = (dtScale: number) => {
    const isHolding = state.cursor.active && state.idleCountdown > 0;
    if (state.idleCountdown > 0) {
      state.idleCountdown = Math.max(0, state.idleCountdown - dtScale);
    }

    if (state.cursor.active) {
      if (state.cursor.x < -500) {
        state.cursor.x = state.cursor.tx;
        state.cursor.y = state.cursor.ty;
      }
      const posLerp = 1 - Math.pow(1 - 0.22, dtScale);
      state.cursor.x += (state.cursor.tx - state.cursor.x) * posLerp;
      state.cursor.y += (state.cursor.ty - state.cursor.y) * posLerp;
    }

    const targetPresence = isHolding ? 1 : 0;
    const presenceLerp = 1 - Math.pow(1 - (isHolding ? 0.16 : 0.075), dtScale);
    state.cursor.presence +=
      (targetPresence - state.cursor.presence) * presenceLerp;

    if (state.cursor.presence <= 0.006 && !isHolding) {
      state.cursor.presence = 0;
      clearPreviousRegion(true);
      return false; // Signal loop to sleep at 0% CPU
    }

    clearPreviousRegion(false);

    const p = state.cursor.presence;
    const spotRadius = clamp(Math.min(state.w, state.h) * 0.2, 138, 188);
    const spotRadiusSq = spotRadius * spotRadius;
    const invSpotRadius = 1 / Math.max(1, spotRadius);

    // Subtle drafting lamp spotlight (bounded drawImage/arc, never full-screen fillRect)
    drawGlow(
      state.cursor.x,
      state.cursor.y,
      spotRadius,
      (ink.isDark ? 0.055 : 0.035) * p,
    );

    // Illuminate pixel-aligned CSS grid intersections inside spotlight radius
    const grid = state.grid;
    const major = state.major;
    const majorStepRows = Math.max(1, Math.round(major / grid));
    const minK = Math.ceil(
      (state.cursor.x - spotRadius - state.gridOriginX) / grid,
    );
    const maxK = Math.floor(
      (state.cursor.x + spotRadius - state.gridOriginX) / grid,
    );
    const minRow = Math.max(0, Math.ceil((state.cursor.y - spotRadius) / grid));
    const maxRow = Math.min(
      Math.floor(state.h / grid),
      Math.floor((state.cursor.y + spotRadius) / grid),
    );

    const maxCrossAlpha = ink.isDark ? 0.4 : 0.32;
    const crossBuckets: Array<Path2D | null> | null = supportsPath2D
      ? new Array<Path2D | null>(CROSS_BUCKET_COUNT).fill(null)
      : null;

    ctx.lineWidth = 1;
    for (let k = minK; k <= maxK; k++) {
      const gx = state.gridOriginX + k * grid;
      if (gx < 0 || gx > state.w) continue;
      const majorMod = positiveMod(gx - state.majorOriginX, major);
      const isMajorCol = majorMod < 0.75 || major - majorMod < 0.75;

      for (let row = minRow; row <= maxRow; row++) {
        const gy = row * grid;
        const dx = gx - state.cursor.x;
        const dy = gy - state.cursor.y;
        const distSq = dx * dx + dy * dy;
        if (distSq >= spotRadiusSq) continue;

        const dist = Math.sqrt(distSq);
        const falloff = Math.pow(1 - dist * invSpotRadius, 1.55) * p;
        const isMajorNode = isMajorCol && row % majorStepRows === 0;

        if (isMajorNode) {
          drawFourPointStar(
            gx + 0.5,
            gy + 0.5,
            4.8 * (0.72 + falloff * 0.38),
            falloff * (ink.isDark ? 0.68 : 0.54),
            true,
          );
        } else {
          const arm = 2.6 + falloff * 1.9;
          const cx = gx + 0.5;
          const cy = gy + 0.5;
          if (crossBuckets) {
            const alpha = falloff * maxCrossAlpha;
            const bucketIdx = Math.min(
              CROSS_BUCKET_COUNT - 1,
              Math.floor((alpha / maxCrossAlpha) * CROSS_BUCKET_COUNT),
            );
            let path = crossBuckets[bucketIdx];
            if (!path) {
              path = new Path2D();
              crossBuckets[bucketIdx] = path;
            }
            path.moveTo(cx - arm, cy);
            path.lineTo(cx + arm, cy);
            path.moveTo(cx, cy - arm);
            path.lineTo(cx, cy + arm);
          } else {
            ctx.strokeStyle = inkRgba(falloff * maxCrossAlpha);
            ctx.beginPath();
            ctx.moveTo(cx - arm, cy);
            ctx.lineTo(cx + arm, cy);
            ctx.moveTo(cx, cy - arm);
            ctx.lineTo(cx, cy + arm);
            ctx.stroke();
          }
        }
      }
    }

    if (crossBuckets) {
      for (let b = 0; b < CROSS_BUCKET_COUNT; b++) {
        const path = crossBuckets[b];
        if (!path) continue;
        const bucketAlpha = ((b + 0.5) / CROSS_BUCKET_COUNT) * maxCrossAlpha;
        ctx.strokeStyle = inkRgba(bucketAlpha);
        ctx.stroke(path);
      }
    }

    // Left margin-line vernier T-square tick gliding smoothly along cursor Y
    const hasMarginTick =
      state.marginLineX > 8 && state.marginLineX < state.w * 0.4;
    if (hasMarginTick) {
      const my = state.cursor.y;
      ctx.strokeStyle = inkRgba(0.48 * p);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(state.marginLineX - 7, my);
      ctx.lineTo(state.marginLineX + 8, my);
      ctx.stroke();
      drawFourPointStar(state.marginLineX + 0.5, my, 3.6, 0.56 * p, false);
    }

    // Track tight dirty rectangle for next frame's clearRect
    const pad = spotRadius + 16;
    const minX = Math.max(
      0,
      Math.floor(
        hasMarginTick
          ? Math.min(state.cursor.x - pad, state.marginLineX - 12)
          : state.cursor.x - pad,
      ),
    );
    const minY = Math.max(0, Math.floor(state.cursor.y - pad));
    const maxX = Math.min(
      state.w,
      Math.ceil(
        hasMarginTick
          ? Math.max(state.cursor.x + pad, state.marginLineX + 12)
          : state.cursor.x + pad,
      ),
    );
    const maxY = Math.min(state.h, Math.ceil(state.cursor.y + pad));
    state.dirty = {
      x: minX,
      y: minY,
      w: Math.max(0, maxX - minX),
      h: Math.max(0, maxY - minY),
    };

    return true;
  };

  const scrollTracker = createScrollActivityTracker(controller.signal);

  const stop = () => {
    if (state.raf) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
      pacer.reset();
    }
  };

  const tick = (timestamp: number) => {
    if (prefersReduced || isDocumentBackgroundSuspended()) {
      stop();
      if (state.allocated && state.dirty) {
        clearPreviousRegion(true);
      }
      return;
    }

    const pacing = pacer.shouldDraw(
      timestamp,
      true,
      scrollTracker.isScrolling(),
    );

    if (!pacing.draw) {
      state.raf = requestAnimationFrame(tick);
      return;
    }

    const keepRunning = drawFrame(pacing.dtScale);
    if (keepRunning && !prefersReduced && !isDocumentBackgroundSuspended()) {
      state.raf = requestAnimationFrame(tick);
    } else {
      state.raf = 0;
      pacer.reset();
    }
  };

  const wake = () => {
    if (prefersReduced || isDocumentBackgroundSuspended()) return;
    if (!state.allocated) {
      allocateBackingStore();
    }
    if (!state.raf) {
      pacer.reset();
      state.raf = requestAnimationFrame(tick);
    }
  };

  let lastTheme = document.documentElement.dataset.theme;
  const themeObserver = new MutationObserver(() => {
    const nextTheme = document.documentElement.dataset.theme;
    const themeChanged = nextTheme !== lastTheme;
    lastTheme = nextTheme;
    if (themeChanged) {
      rebuildInkAssets();
    }
    if (isDocumentBackgroundSuspended()) {
      stop();
      return;
    }
    if (state.cursor.presence > 0.01 && !prefersReduced) {
      wake();
    }
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [...ROOT_OBSERVER_ATTRIBUTE_FILTER],
  });

  const onPointerMove = (event: PointerEvent) => {
    if (prefersReduced || isTouchPointerEvent(event)) return;
    state.cursor.tx = event.clientX - state.rectLeft;
    state.cursor.ty = event.clientY - state.rectTop;
    state.cursor.active = true;
    state.idleCountdown = IDLE_HOLD_FRAMES;
    wake();
  };

  const onPointerLeave = () => {
    state.cursor.active = false;
    state.idleCountdown = 0;
    if (state.cursor.presence > 0.01) {
      wake();
    }
  };

  const onReducedMotionChange = () => {
    prefersReduced = reducedMedia.matches;
    if (prefersReduced) {
      stop();
      state.cursor.active = false;
      state.cursor.presence = 0;
      if (state.allocated) {
        clearPreviousRegion(true);
      }
    }
  };

  const onVisibility = () => {
    if (isDocumentBackgroundSuspended()) {
      stop();
    }
  };

  const onResize = createResizeScheduler(() => {
    resize(false);
    if (state.cursor.presence > 0.01 && !prefersReduced) {
      wake();
    }
  }, controller.signal);

  const cleanup = () => {
    stop();
    themeObserver.disconnect();
    controller.abort();
  };

  browserWindow.__homeShellContentBackgroundCleanup = cleanup;

  window.addEventListener("resize", onResize, {
    passive: true,
    signal: controller.signal,
  });
  window.addEventListener("scroll", scrollTracker.onScroll, {
    passive: true,
    signal: controller.signal,
  });
  document.addEventListener("visibilitychange", onVisibility, {
    signal: controller.signal,
  });
  window.addEventListener("pointermove", onPointerMove, {
    passive: true,
    signal: controller.signal,
  });
  window.addEventListener("pointerleave", onPointerLeave, {
    passive: true,
    signal: controller.signal,
  });
  reducedMedia.addEventListener("change", onReducedMotionChange, {
    signal: controller.signal,
  });

  // Initialize geometry silently and stay asleep at 0% CPU until pointer interaction
  resize(false);
}
