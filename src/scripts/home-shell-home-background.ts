import {
  ROOT_OBSERVER_ATTRIBUTE_FILTER,
  computeCanvasScale,
  createFramePacer,
  createResizeScheduler,
  createScrollActivityTracker,
  isDocumentBackgroundSuspended,
  isTouchPointerEvent,
  resolveBackgroundPerfTier,
} from "./home-shell-background-perf";

type SnowLayer = 0 | 1 | 2;

type SnowFlake = {
  layer: SnowLayer;
  rounded: boolean;
  x: number;
  y: number;
  size: number;
  baseVx: number;
  baseVy: number;
  vx: number;
  vy: number;
  rot: number;
  rotSpeed: number;
  spinBoost: number;
  alpha: number;
  glow: number;
  swayPhase: number;
};

type SnowPalette = {
  ink: string;
  alphaScale: number;
  isDark: boolean;
};

type HoveredBounds = {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
};

type HomeShellHomeBackgroundWindow = Window & {
  __homeShellHomeBackgroundCleanup?: () => void;
};

const SNOW_CANVAS_SELECTOR = ".snow-bg__canvas";
const HOME_INTERACTIVE_SELECTOR =
  ".profile-avatar-wrap, .latest-article-link, .home-activity-card, .githeatmap-link";
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";
const SPRITE_SIZE = 64;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

const seeded = (seed: number) => {
  const raw = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return raw - Math.floor(raw);
};

const resolvePalette = (canvas: HTMLCanvasElement): SnowPalette => {
  const container = canvas.parentElement;
  const forcedDark = container?.dataset.mode === "dark";
  const isDark =
    forcedDark || document.documentElement.dataset.theme === "dark";
  const target = container ?? document.documentElement;
  const styles = getComputedStyle(target);
  const ink =
    styles.getPropertyValue("--snow-ink").trim() ||
    (isDark ? "#ffffff" : "#646b77");
  const parsedScale = Number.parseFloat(
    styles.getPropertyValue("--snow-alpha-scale"),
  );
  const alphaScale = Number.isFinite(parsedScale)
    ? clamp(parsedScale, 0.2, 1.2)
    : isDark
      ? 0.56
      : 0.72;

  return { ink, alphaScale, isDark };
};

const drawSnowflakeVector = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rounded: boolean,
  ink: string,
) => {
  const scale = size / SPRITE_SIZE;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.strokeStyle = ink;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = rounded ? 2.7 : 1.9;

  for (let k = 0; k < 6; k++) {
    ctx.save();
    ctx.rotate((k * Math.PI) / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, rounded ? -23 : -20);
    ctx.moveTo(0, -19);
    ctx.lineTo(-5.5, -13);
    ctx.moveTo(0, -19);
    ctx.lineTo(5.5, -13);
    ctx.moveTo(0, -12);
    ctx.lineTo(-4.5, -7.5);
    ctx.moveTo(0, -12);
    ctx.lineTo(4.5, -7.5);
    ctx.stroke();
    ctx.restore();
  }

  if (!rounded) {
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3 - Math.PI / 2;
      const px = Math.cos(a) * 4.6;
      const py = Math.sin(a) * 4.6;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
  }

  ctx.restore();
};

const buildSprite = (
  rounded: boolean,
  ink: string,
): HTMLCanvasElement | null => {
  if (typeof document.createElement !== "function") return null;
  const offscreen = document.createElement("canvas");
  if (!(offscreen instanceof HTMLCanvasElement)) return null;
  offscreen.width = SPRITE_SIZE;
  offscreen.height = SPRITE_SIZE;
  const offCtx = offscreen.getContext("2d", { alpha: true });
  if (!offCtx) return null;
  drawSnowflakeVector(
    offCtx,
    SPRITE_SIZE * 0.5,
    SPRITE_SIZE * 0.5,
    SPRITE_SIZE,
    rounded,
    ink,
  );
  return offscreen;
};

const makeFlake = (index: number, width: number, height: number): SnowFlake => {
  const layer: SnowLayer = index % 4 === 0 ? 2 : index % 3 === 0 ? 1 : 0;
  const rounded = index % 3 === 1;
  const size =
    layer === 2
      ? 14 + (index % 7)
      : layer === 1
        ? 10.5 + (index % 6)
        : 8 + (index % 5);
  const baseVy =
    layer === 2
      ? 0.54 + seeded(index * 5 + 1) * 0.24
      : layer === 1
        ? 0.36 + seeded(index * 5 + 1) * 0.16
        : 0.22 + seeded(index * 5 + 1) * 0.12;
  const driftDir = index % 6 === 0 ? -1 : 1;
  const baseVx = driftDir * (0.07 + seeded(index * 5 + 2) * 0.15);
  const spinDir = index % 4 === 0 || index % 4 === 3 ? -1 : 1;
  const rotSpeed =
    layer === 2
      ? spinDir * (0.008 + seeded(index * 5 + 3) * 0.007)
      : layer === 1
        ? spinDir * (0.003 + seeded(index * 5 + 3) * 0.004)
        : 0;
  const alpha =
    layer === 2
      ? 0.56 + ((index * 11) % 26) / 100
      : layer === 1
        ? 0.44 + ((index * 11) % 22) / 100
        : 0.32 + ((index * 11) % 18) / 100;

  return {
    layer,
    rounded,
    x: seeded(index * 7 + 1) * width,
    y: seeded(index * 7 + 2) * height,
    size,
    baseVx,
    baseVy,
    vx: 0,
    vy: 0,
    rot: seeded(index * 7 + 3) * Math.PI * 2,
    rotSpeed,
    spinBoost: 0,
    alpha,
    glow: 0,
    swayPhase: seeded(index * 7 + 4) * Math.PI * 2,
  };
};

export function cleanupHomeShellHomeBackground() {
  const browserWindow = window as HomeShellHomeBackgroundWindow;
  browserWindow.__homeShellHomeBackgroundCleanup?.();
  browserWindow.__homeShellHomeBackgroundCleanup = undefined;
}

export function initHomeShellHomeBackground() {
  cleanupHomeShellHomeBackground();

  const canvas = document.querySelector(SNOW_CANVAS_SELECTOR);
  if (!(canvas instanceof HTMLCanvasElement)) return;

  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  const browserWindow = window as HomeShellHomeBackgroundWindow;
  const container = canvas.parentElement;
  const animated = container?.dataset.animated !== "false";
  const reducedMedia = matchMedia(REDUCED_MOTION_MEDIA_QUERY);
  let prefersReduced = reducedMedia.matches || !animated;
  let perfTier = resolveBackgroundPerfTier();
  const controller = new AbortController();

  let palette = resolvePalette(canvas);
  let crystalSprite = buildSprite(false, palette.ink);
  let roundedSprite = buildSprite(true, palette.ink);

  const state: {
    w: number;
    h: number;
    scale: number;
    rectLeft: number;
    rectTop: number;
    flakes: SnowFlake[];
    raf: number;
    elapsed: number;
    cursor: {
      x: number;
      y: number;
      tx: number;
      ty: number;
      vx: number;
      vy: number;
      active: boolean;
      presence: number;
    };
    hoveredEl: Element | null;
    cachedBounds: HoveredBounds | null;
    hoverFocus: {
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      strength: number;
    };
  } = {
    w: 0,
    h: 0,
    scale: 1,
    rectLeft: 0,
    rectTop: 0,
    flakes: [],
    raf: 0,
    elapsed: 0,
    cursor: {
      x: -999,
      y: -999,
      tx: -999,
      ty: -999,
      vx: 0,
      vy: 0,
      active: false,
      presence: 0,
    },
    hoveredEl: null,
    cachedBounds: null,
    hoverFocus: { cx: 0, cy: 0, rx: 0, ry: 0, strength: 0 },
  };

  const pacer = createFramePacer(() => perfTier, {
    activeFps: 60,
    idleFps: 30,
    scrollFps: 20,
  });

  const refreshHoveredBounds = () => {
    if (
      !state.hoveredEl ||
      typeof state.hoveredEl.getBoundingClientRect !== "function"
    ) {
      state.cachedBounds = null;
      return;
    }
    const rect = state.hoveredEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      state.cachedBounds = null;
      return;
    }
    state.cachedBounds = {
      cx: rect.left - state.rectLeft + rect.width * 0.5,
      cy: rect.top - state.rectTop + rect.height * 0.5,
      rx: rect.width * 0.5 + 22,
      ry: rect.height * 0.5 + 22,
    };
  };

  const refreshSprites = () => {
    palette = resolvePalette(canvas);
    crystalSprite = buildSprite(false, palette.ink);
    roundedSprite = buildSprite(true, palette.ink);
  };

  const resize = () => {
    perfTier = resolveBackgroundPerfTier();
    const rect = canvas.getBoundingClientRect();
    state.rectLeft = rect.left ?? 0;
    state.rectTop = rect.top ?? 0;
    const prevW = state.w || rect.width || 1;
    const prevH = state.h || rect.height || 1;
    const nextW = Math.max(1, Math.floor(rect.width));
    const nextH = Math.max(1, Math.floor(rect.height));
    const scale = computeCanvasScale(nextW, nextH, perfTier);
    const backingW = Math.floor(nextW * scale);
    const backingH = Math.floor(nextH * scale);

    state.w = nextW;
    state.h = nextH;
    state.scale = scale;

    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    const compact = perfTier.mobile || perfTier.coarsePointer;
    const areaDivisor = compact ? 30000 : perfTier.lowPower ? 32000 : 28000;
    const minCount = compact ? 18 : 32;
    const maxCount = compact ? 32 : perfTier.lowPower ? 42 : 52;
    const targetCount = clamp(
      Math.round((state.w * state.h) / areaDivisor),
      minCount,
      maxCount,
    );
    if (state.flakes.length === 0) {
      state.flakes = Array.from({ length: targetCount }, (_, i) =>
        makeFlake(i, state.w, state.h),
      );
    } else {
      const rx = state.w / prevW;
      const ry = state.h / prevH;
      for (const f of state.flakes) {
        f.x = clamp(f.x * rx, -16, state.w + 16);
        f.y = clamp(f.y * ry, -16, state.h + 16);
      }
      while (state.flakes.length < targetCount) {
        state.flakes.push(makeFlake(state.flakes.length, state.w, state.h));
      }
      while (state.flakes.length > targetCount) {
        state.flakes.pop();
      }
    }

    if (state.hoveredEl) {
      refreshHoveredBounds();
    }
  };

  const draw = (dtScale = 1) => {
    const scale = state.scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, state.w, state.h);

    const windRadius = clamp(Math.min(state.w, state.h) * 0.2, 128, 195);
    const windRadiusSq = windRadius * windRadius;

    if (!prefersReduced) {
      state.elapsed += dtScale;

      if (state.cursor.active) {
        if (state.cursor.x < -500) {
          state.cursor.x = state.cursor.tx;
          state.cursor.y = state.cursor.ty;
        }
        const lerp = 1 - Math.pow(1 - 0.2, dtScale);
        const nx = state.cursor.x + (state.cursor.tx - state.cursor.x) * lerp;
        const ny = state.cursor.y + (state.cursor.ty - state.cursor.y) * lerp;
        state.cursor.vx = clamp(
          (nx - state.cursor.x) / Math.max(0.5, dtScale),
          -22,
          22,
        );
        state.cursor.vy = clamp(
          (ny - state.cursor.y) / Math.max(0.5, dtScale),
          -22,
          22,
        );
        state.cursor.x = nx;
        state.cursor.y = ny;
        state.cursor.presence +=
          (1 - state.cursor.presence) * (1 - Math.pow(1 - 0.14, dtScale));
      } else {
        state.cursor.presence +=
          (0 - state.cursor.presence) * (1 - Math.pow(1 - 0.08, dtScale));
        const velDecay = Math.pow(0.88, dtScale);
        state.cursor.vx *= velDecay;
        state.cursor.vy *= velDecay;
      }

      if (state.cachedBounds) {
        const b = state.cachedBounds;
        const focusLerp = 1 - Math.pow(1 - 0.18, dtScale);
        if (state.hoverFocus.strength < 0.02) {
          state.hoverFocus.cx = b.cx;
          state.hoverFocus.cy = b.cy;
          state.hoverFocus.rx = b.rx;
          state.hoverFocus.ry = b.ry;
        } else {
          state.hoverFocus.cx += (b.cx - state.hoverFocus.cx) * focusLerp;
          state.hoverFocus.cy += (b.cy - state.hoverFocus.cy) * focusLerp;
          state.hoverFocus.rx += (b.rx - state.hoverFocus.rx) * focusLerp;
          state.hoverFocus.ry += (b.ry - state.hoverFocus.ry) * focusLerp;
        }
        state.hoverFocus.strength +=
          (1 - state.hoverFocus.strength) * (1 - Math.pow(1 - 0.12, dtScale));
      } else {
        state.hoverFocus.strength +=
          (0 - state.hoverFocus.strength) * (1 - Math.pow(1 - 0.08, dtScale));
      }
    }

    const drag = Math.pow(0.945, dtScale);
    const spinDrag = Math.pow(0.955, dtScale);
    const glowLerp = 1 - Math.pow(1 - 0.12, dtScale);
    const spinBoostLerp = 1 - Math.pow(1 - 0.15, dtScale);
    const canDrawSprite = typeof ctx.drawImage === "function";

    for (const f of state.flakes) {
      if (!prefersReduced) {
        const sway =
          Math.sin(state.elapsed * 0.015 + f.swayPhase) *
          0.16 *
          (f.layer + 1) *
          0.45;
        let targetGlow = 0;

        if (state.cursor.presence > 0.02) {
          const dx = f.x - state.cursor.x;
          const dy = f.y - state.cursor.y;
          const dSq = dx * dx + dy * dy;
          if (dSq < windRadiusSq) {
            const d = Math.sqrt(dSq);
            const influence =
              Math.pow(1 - d / windRadius, 1.35) * state.cursor.presence;
            const depthWeight =
              f.layer === 2 ? 1.18 : f.layer === 1 ? 0.74 : 0.34;
            const radial = d > 1 ? influence * 0.38 * depthWeight : 0;
            const invD = 1 / Math.max(1, d);
            f.vx +=
              (state.cursor.vx * 0.1 * influence * depthWeight +
                dx * invD * radial) *
              dtScale;
            f.vy +=
              (state.cursor.vy * 0.075 * influence * depthWeight +
                dy * invD * radial * 0.5) *
              dtScale;
            f.spinBoost +=
              (0.045 * influence * depthWeight - f.spinBoost) * spinBoostLerp;
            targetGlow = influence;
          }
        }

        if (state.hoverFocus.strength > 0.02) {
          const ndx =
            (f.x - state.hoverFocus.cx) / Math.max(1, state.hoverFocus.rx);
          const ndy =
            (f.y - state.hoverFocus.cy) / Math.max(1, state.hoverFocus.ry);
          const ndSq = ndx * ndx + ndy * ndy;
          if (ndSq < 1.4884 && ndSq > 0.0144) {
            const nd = Math.sqrt(ndSq);
            const push = (1 - nd / 1.22) * 0.22 * state.hoverFocus.strength;
            f.vx += (ndx / nd) * push * dtScale;
            f.vy += (ndy / nd) * push * 0.4 * dtScale;
            targetGlow = Math.max(
              targetGlow,
              (1 - nd / 1.22) * 0.45 * state.hoverFocus.strength,
            );
          }
        }

        f.vx = clamp(f.vx * drag, -6, 6);
        f.vy = clamp(f.vy * drag, -4, 6);
        f.spinBoost *= spinDrag;
        f.glow += (targetGlow - f.glow) * glowLerp;

        f.x += (f.baseVx + sway + f.vx) * dtScale;
        f.y += (f.baseVy + f.vy) * dtScale;
        f.rot += (f.rotSpeed + f.spinBoost) * dtScale;

        if (f.y > state.h + 24) f.y = -24;
        else if (f.y < -26) f.y = state.h + 22;
        if (f.x > state.w + 24) f.x = -24;
        else if (f.x < -26) f.x = state.w + 22;
      }

      const drawAlpha = clamp(
        f.alpha * palette.alphaScale + f.glow * (palette.isDark ? 0.42 : 0.34),
        0,
        0.95,
      );
      const drawSize = f.size * (1 + f.glow * 0.16);
      const sprite = f.rounded ? roundedSprite : crystalSprite;

      if (sprite && canDrawSprite) {
        const cos = Math.cos(f.rot) * scale;
        const sin = Math.sin(f.rot) * scale;
        ctx.setTransform(cos, sin, -sin, cos, f.x * scale, f.y * scale);
        ctx.globalAlpha = drawAlpha;
        const half = drawSize * 0.5;
        ctx.drawImage(sprite, -half, -half, drawSize, drawSize);
      } else {
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.save();
        ctx.globalAlpha = drawAlpha;
        drawSnowflakeVector(ctx, f.x, f.y, drawSize, f.rounded, palette.ink);
        ctx.restore();
      }
    }

    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.globalAlpha = 1;
  };

  const scrollTracker = createScrollActivityTracker(controller.signal, {
    shouldTick: () => state.hoveredEl !== null,
    onScrollTick: () => {
      if (state.hoveredEl) refreshHoveredBounds();
    },
  });

  const stop = () => {
    cancelAnimationFrame(state.raf);
    state.raf = 0;
    pacer.reset();
  };

  const tick = (timestamp: number) => {
    if (isDocumentBackgroundSuspended()) {
      stop();
      return;
    }

    const isInteractive =
      state.cursor.active ||
      state.cursor.presence > 0.02 ||
      state.hoverFocus.strength > 0.02;
    const pacing = pacer.shouldDraw(
      timestamp,
      isInteractive,
      scrollTracker.isScrolling(),
    );

    if (pacing.draw) {
      const startMs =
        typeof performance !== "undefined" &&
        typeof performance.now === "function"
          ? performance.now()
          : 0;
      draw(pacing.dtScale);
      if (startMs > 0) {
        pacer.recordDrawDuration(performance.now() - startMs);
      }
    }

    state.raf = requestAnimationFrame(tick);
  };

  const start = () => {
    if (!state.raf && !prefersReduced && !isDocumentBackgroundSuspended()) {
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
      refreshSprites();
    }
    if (isDocumentBackgroundSuspended()) {
      stop();
      return;
    }
    if (prefersReduced) {
      if (themeChanged) draw(1);
    } else {
      start();
    }
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [...ROOT_OBSERVER_ATTRIBUTE_FILTER],
  });

  const onPointerMove = (event: PointerEvent) => {
    if (isTouchPointerEvent(event)) return;
    state.cursor.tx = event.clientX - state.rectLeft;
    state.cursor.ty = event.clientY - state.rectTop;
    state.cursor.active = true;
    const target = event.target;
    const nextEl =
      target && typeof (target as Element).closest === "function"
        ? (target as Element).closest(HOME_INTERACTIVE_SELECTOR)
        : null;
    if (nextEl !== state.hoveredEl) {
      state.hoveredEl = nextEl;
      refreshHoveredBounds();
    }
  };

  const onPointerLeave = () => {
    state.cursor.active = false;
    state.hoveredEl = null;
    state.cachedBounds = null;
  };

  const onReducedMotionChange = () => {
    prefersReduced = reducedMedia.matches || !animated;
    if (prefersReduced) {
      stop();
      state.cursor.active = false;
      state.hoveredEl = null;
      state.cachedBounds = null;
      if (!isDocumentBackgroundSuspended()) {
        draw(1);
      }
    } else if (!isDocumentBackgroundSuspended()) {
      start();
    }
  };

  const onVisibility = () => {
    if (isDocumentBackgroundSuspended()) stop();
    else if (prefersReduced) draw(1);
    else start();
  };

  const onResize = createResizeScheduler(() => {
    resize();
    if (prefersReduced) draw(1);
  }, controller.signal);

  const cleanup = () => {
    stop();
    themeObserver.disconnect();
    controller.abort();
  };

  browserWindow.__homeShellHomeBackgroundCleanup = cleanup;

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

  resize();
  if (prefersReduced) draw(1);
  else start();
}
