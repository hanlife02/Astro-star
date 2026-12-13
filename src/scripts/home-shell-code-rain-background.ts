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

type CodeDrop = {
  xNorm: number;
  y: number;
  word: string;
  size: number;
  baseSpeed: number;
  baseAlpha: number;
  focus: number;
  glitchTick: number;
};

type CodeRainInk = {
  r: number;
  g: number;
  b: number;
  isDark: boolean;
};

type WordSprite = {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  wordWidth: number;
};

type HomeShellCodeRainWindow = Window & {
  __homeShellCodeRainBackgroundCleanup?: () => void;
};

const CODERAIN_CANVAS_SELECTOR = ".coderain__canvas";
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";
const DEFAULT_KEYWORDS = [
  "Astro",
  "TypeScript",
  "Markdown",
  "MDX",
  "RSS",
  "Open Web",
] as const;
const GLITCH_CHARS = "01_/<>{}[]*+-";
const MONO_FONT_FAMILY =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
const SPRITE_PAD_X = 2;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

const seeded = (seed: number) => {
  const raw = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return raw - Math.floor(raw);
};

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

const resolveInk = (canvas: HTMLCanvasElement): CodeRainInk => {
  const isDark = document.documentElement.dataset.theme === "dark";
  const target = canvas.parentElement ?? document.documentElement;
  const parsed = parseHexRgb(
    getComputedStyle(target).getPropertyValue("--coderain-ink"),
  );
  if (parsed) return { ...parsed, isDark };
  return isDark
    ? { r: 240, g: 244, b: 252, isDark: true }
    : { r: 20, g: 24, b: 32, isDark: false };
};

const parseKeywords = (raw: string | undefined): readonly string[] => {
  if (!raw) return DEFAULT_KEYWORDS;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const cleaned = parsed
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean);
      if (cleaned.length > 0) return cleaned;
    }
  } catch {
    // Fallback to defaults when malformed
  }
  return DEFAULT_KEYWORDS;
};

const makeDrop = (
  index: number,
  keywords: readonly string[],
  height: number,
): CodeDrop => {
  // Weight ~68% of drops into left and right gutters around the centered reading column
  const u = seeded(index * 7 + 1);
  const xNorm =
    u < 0.34
      ? 0.025 + (u / 0.34) * 0.2
      : u < 0.68
        ? 0.765 + ((u - 0.34) / 0.34) * 0.195
        : 0.245 + ((u - 0.68) / 0.32) * 0.5;
  const isSideGutter = xNorm < 0.24 || xNorm > 0.75;
  const size = 12 + (index % 4) * 1.5;

  return {
    xNorm,
    y: seeded(index * 7 + 2) * height,
    word: keywords[index % keywords.length],
    size,
    baseSpeed: 0.28 + seeded(index * 7 + 3) * 0.42,
    baseAlpha: isSideGutter
      ? 0.12 + seeded(index * 7 + 4) * 0.11
      : 0.045 + seeded(index * 7 + 4) * 0.045,
    focus: 0,
    glitchTick: 0,
  };
};

export function cleanupHomeShellCodeRainBackground() {
  const browserWindow = window as HomeShellCodeRainWindow;
  browserWindow.__homeShellCodeRainBackgroundCleanup?.();
  browserWindow.__homeShellCodeRainBackgroundCleanup = undefined;
}

export function initHomeShellCodeRainBackground() {
  cleanupHomeShellCodeRainBackground();

  const canvas = document.querySelector(CODERAIN_CANVAS_SELECTOR);
  if (!(canvas instanceof HTMLCanvasElement)) return;

  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  const browserWindow = window as HomeShellCodeRainWindow;
  const keywords = parseKeywords(canvas.dataset.keywords);
  const maxDrops = clamp(Number(canvas.dataset.count ?? "42") || 42, 16, 64);
  const reducedMedia = matchMedia(REDUCED_MOTION_MEDIA_QUERY);
  let prefersReduced = reducedMedia.matches;
  let perfTier = resolveBackgroundPerfTier();
  const controller = new AbortController();

  let ink = resolveInk(canvas);
  let inkPalette: AlphaPalette = createAlphaPalette(ink.r, ink.g, ink.b, 64);
  let glowSprite = createRadialGlowSprite(ink.r, ink.g, ink.b, 96, 0.28);
  const widthCache = new Map<string, number>();
  const spriteCache = new Map<string, WordSprite>();
  let spriteScale = 1;

  const clearSpriteCache = () => {
    spriteCache.clear();
  };

  const rebuildInkAssets = () => {
    ink = resolveInk(canvas);
    inkPalette = createAlphaPalette(ink.r, ink.g, ink.b, 64);
    glowSprite = createRadialGlowSprite(ink.r, ink.g, ink.b, 96, 0.28);
    clearSpriteCache();
  };

  const state: {
    w: number;
    h: number;
    scale: number;
    rectLeft: number;
    rectTop: number;
    drops: CodeDrop[];
    raf: number;
    elapsed: number;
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
    rectLeft: 0,
    rectTop: 0,
    drops: [],
    raf: 0,
    elapsed: 0,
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
    idleFps: 30,
    scrollFps: 20,
  });

  const inkRgba = (alpha: number) => inkPalette.sample(alpha);

  const getWordWidth = (word: string, size: number) => {
    const key = `${size}:${word}`;
    const cached = widthCache.get(key);
    if (cached !== undefined) return cached;
    let measured = word.length * size * 0.6;
    if (typeof ctx.measureText === "function") {
      ctx.font = `${size}px ${MONO_FONT_FAMILY}`;
      measured = ctx.measureText(word).width || measured;
    }
    widthCache.set(key, measured);
    return measured;
  };

  const getWordSprite = (word: string, size: number): WordSprite | null => {
    if (
      typeof document.createElement !== "function" ||
      typeof ctx.drawImage !== "function"
    ) {
      return null;
    }
    const key = `${size}:${word}`;
    const cached = spriteCache.get(key);
    if (cached) return cached;

    const wordWidth = getWordWidth(word, size);
    const cssWidth = Math.ceil(wordWidth + SPRITE_PAD_X * 2);
    const cssHeight = Math.ceil(size * 1.6);
    const offscreen = document.createElement("canvas");
    if (!(offscreen instanceof HTMLCanvasElement)) return null;
    offscreen.width = Math.max(1, Math.ceil(cssWidth * spriteScale));
    offscreen.height = Math.max(1, Math.ceil(cssHeight * spriteScale));
    const offCtx = offscreen.getContext("2d", { alpha: true });
    if (!offCtx) return null;

    offCtx.setTransform(spriteScale, 0, 0, spriteScale, 0, 0);
    offCtx.font = `${size}px ${MONO_FONT_FAMILY}`;
    offCtx.textBaseline = "middle";
    offCtx.fillStyle = inkRgba(1);
    offCtx.fillText(word, SPRITE_PAD_X, cssHeight * 0.5);

    const sprite: WordSprite = {
      canvas: offscreen,
      width: cssWidth,
      height: cssHeight,
      wordWidth,
    };
    spriteCache.set(key, sprite);
    return sprite;
  };

  const resize = () => {
    perfTier = resolveBackgroundPerfTier();
    const rect = canvas.getBoundingClientRect();
    state.rectLeft = rect.left ?? 0;
    state.rectTop = rect.top ?? 0;
    const prevH = state.h || rect.height || 1;
    const nextW = Math.max(1, Math.floor(rect.width));
    const nextH = Math.max(1, Math.floor(rect.height));
    const scale = computeCanvasScale(nextW, nextH, perfTier);
    const backingW = Math.floor(nextW * scale);
    const backingH = Math.floor(nextH * scale);

    state.w = nextW;
    state.h = nextH;
    state.scale = scale;

    if (spriteScale !== scale) {
      spriteScale = scale;
      clearSpriteCache();
    }

    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    const compact = perfTier.mobile || perfTier.coarsePointer;
    const areaDivisor = compact ? 30000 : perfTier.lowPower ? 30000 : 28000;
    const minCount = compact ? 14 : 20;
    const maxResponsive = compact
      ? Math.min(26, maxDrops)
      : perfTier.lowPower
        ? Math.min(34, maxDrops)
        : maxDrops;
    const responsiveCount = clamp(
      Math.round((state.w * state.h) / areaDivisor),
      minCount,
      maxResponsive,
    );
    if (state.drops.length === 0) {
      state.drops = Array.from({ length: responsiveCount }, (_, index) =>
        makeDrop(index, keywords, state.h),
      );
    } else {
      const ratioY = state.h / prevH;
      for (const drop of state.drops) {
        drop.y = clamp(drop.y * ratioY, -24, state.h + 24);
      }
      while (state.drops.length < responsiveCount) {
        state.drops.push(makeDrop(state.drops.length, keywords, state.h));
      }
      while (state.drops.length > responsiveCount) {
        state.drops.pop();
      }
    }
  };

  const draw = (dtScale = 1) => {
    ctx.clearRect(0, 0, state.w, state.h);

    const focusRadius = clamp(Math.min(state.w, state.h) * 0.19, 115, 185);
    const focusRadiusSq = focusRadius * focusRadius;

    if (!prefersReduced) {
      state.elapsed += dtScale;
      if (state.cursor.active) {
        if (state.cursor.x < -500) {
          state.cursor.x = state.cursor.tx;
          state.cursor.y = state.cursor.ty;
        }
        const lerp = 1 - Math.pow(1 - 0.18, dtScale);
        state.cursor.x += (state.cursor.tx - state.cursor.x) * lerp;
        state.cursor.y += (state.cursor.ty - state.cursor.y) * lerp;
        state.cursor.presence +=
          (1 - state.cursor.presence) * (1 - Math.pow(1 - 0.14, dtScale));
      } else {
        state.cursor.presence +=
          (0 - state.cursor.presence) * (1 - Math.pow(1 - 0.08, dtScale));
      }
    }

    if (!prefersReduced && state.cursor.presence > 0.02) {
      const auraAlpha = (ink.isDark ? 0.055 : 0.03) * state.cursor.presence;
      if (glowSprite && typeof ctx.drawImage === "function") {
        ctx.globalAlpha = clamp(auraAlpha, 0, 1);
        ctx.drawImage(
          glowSprite,
          state.cursor.x - focusRadius,
          state.cursor.y - focusRadius,
          focusRadius * 2,
          focusRadius * 2,
        );
        ctx.globalAlpha = 1;
      } else if (typeof ctx.createRadialGradient === "function") {
        const aura = ctx.createRadialGradient(
          state.cursor.x,
          state.cursor.y,
          0,
          state.cursor.x,
          state.cursor.y,
          focusRadius,
        );
        aura.addColorStop(0, inkRgba(auraAlpha));
        aura.addColorStop(1, inkRgba(0));
        ctx.fillStyle = aura;
        ctx.fillRect(
          state.cursor.x - focusRadius,
          state.cursor.y - focusRadius,
          focusRadius * 2,
          focusRadius * 2,
        );
      }
    }

    ctx.textBaseline = "middle";
    const focusLerp = 1 - Math.pow(1 - 0.14, dtScale);
    const darkBoost = ink.isDark ? 0.07 : 0;
    const focusBoostScale = ink.isDark ? 0.56 : 0.44;
    let lastFontSize = -1;

    for (const drop of state.drops) {
      const px = drop.xNorm * state.w;
      const wordW = getWordWidth(drop.word, drop.size);

      if (!prefersReduced) {
        let targetFocus = 0;
        if (state.cursor.presence > 0.02) {
          const dx = px + wordW * 0.5 - state.cursor.x;
          const dy = drop.y - state.cursor.y;
          const dSq = dx * dx + dy * dy;
          if (dSq < focusRadiusSq) {
            const d = Math.sqrt(dSq);
            targetFocus =
              Math.pow(1 - d / focusRadius, 1.35) * state.cursor.presence;
          }
        }

        const prevFocus = drop.focus;
        drop.focus += (targetFocus - drop.focus) * focusLerp;
        if (prevFocus < 0.34 && drop.focus >= 0.34) {
          drop.glitchTick = 7;
        }
        if (drop.glitchTick > 0) {
          drop.glitchTick = Math.max(0, drop.glitchTick - dtScale);
        }

        // Breakpoint deceleration: focused keywords slow down smoothly to ~16% cruise speed
        const speedFactor = 1 - drop.focus * 0.84;
        drop.y += drop.baseSpeed * speedFactor * dtScale;
        if (drop.y > state.h + 28) {
          drop.y = -24;
        }
      } else {
        drop.focus = 0;
        drop.glitchTick = 0;
      }

      const alpha = clamp(
        drop.baseAlpha + darkBoost + drop.focus * focusBoostScale,
        0,
        0.82,
      );

      const isGlitched = drop.glitchTick > 1 && drop.word.length > 0;
      const sprite =
        !prefersReduced && !isGlitched
          ? getWordSprite(drop.word, drop.size)
          : null;

      if (sprite) {
        ctx.globalAlpha = alpha;
        ctx.drawImage(
          sprite.canvas,
          px - SPRITE_PAD_X,
          drop.y - sprite.height * 0.5,
          sprite.width,
          sprite.height,
        );
        ctx.globalAlpha = 1;
      } else {
        let displayWord = drop.word;
        if (isGlitched) {
          const charIdx =
            Math.floor(state.elapsed + drop.xNorm * 100) % displayWord.length;
          const glitchChar =
            GLITCH_CHARS[
              Math.floor(state.elapsed * 2 + charIdx) % GLITCH_CHARS.length
            ];
          displayWord =
            displayWord.slice(0, charIdx) +
            glitchChar +
            displayWord.slice(charIdx + 1);
        }

        if (lastFontSize !== drop.size) {
          ctx.font = `${drop.size}px ${MONO_FONT_FAMILY}`;
          lastFontSize = drop.size;
        }
        ctx.fillStyle = inkRgba(alpha);
        ctx.fillText(displayWord, px, drop.y);
      }

      if (drop.focus > 0.42) {
        ctx.fillStyle = inkRgba((drop.focus - 0.42) * 1.1);
        ctx.fillRect(
          px + wordW + 3,
          drop.y - drop.size * 0.4,
          5,
          drop.size * 0.8,
        );
      }
    }
    ctx.globalAlpha = 1;
  };

  const scrollTracker = createScrollActivityTracker(controller.signal);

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

    const isInteractive = state.cursor.active || state.cursor.presence > 0.02;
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
      rebuildInkAssets();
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
  };

  const onPointerLeave = () => {
    state.cursor.active = false;
  };

  const onReducedMotionChange = () => {
    prefersReduced = reducedMedia.matches;
    if (prefersReduced) {
      stop();
      state.cursor.active = false;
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
    clearSpriteCache();
    themeObserver.disconnect();
    controller.abort();
  };

  browserWindow.__homeShellCodeRainBackgroundCleanup = cleanup;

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
