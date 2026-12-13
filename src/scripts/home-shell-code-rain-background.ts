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
  const dpr = () => Math.min(2, window.devicePixelRatio || 1);
  const controller = new AbortController();

  let ink = resolveInk(canvas);
  const widthCache = new Map<string, number>();

  const state: {
    w: number;
    h: number;
    rectLeft: number;
    rectTop: number;
    drops: CodeDrop[];
    raf: number;
    elapsed: number;
    lastTimestamp: number;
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
    rectLeft: 0,
    rectTop: 0,
    drops: [],
    raf: 0,
    elapsed: 0,
    lastTimestamp: 0,
    cursor: {
      x: -999,
      y: -999,
      tx: -999,
      ty: -999,
      active: false,
      presence: 0,
    },
  };

  const inkRgba = (alpha: number) =>
    `rgba(${ink.r}, ${ink.g}, ${ink.b}, ${clamp(alpha, 0, 1)})`;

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

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const scale = dpr();
    state.rectLeft = rect.left ?? 0;
    state.rectTop = rect.top ?? 0;
    const prevH = state.h || rect.height || 1;
    state.w = Math.max(1, Math.floor(rect.width));
    state.h = Math.max(1, Math.floor(rect.height));
    canvas.width = Math.floor(state.w * scale);
    canvas.height = Math.floor(state.h * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    const responsiveCount = clamp(
      Math.round((state.w * state.h) / 26000),
      20,
      maxDrops,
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

    if (
      !prefersReduced &&
      state.cursor.presence > 0.02 &&
      typeof ctx.createRadialGradient === "function"
    ) {
      const aura = ctx.createRadialGradient(
        state.cursor.x,
        state.cursor.y,
        0,
        state.cursor.x,
        state.cursor.y,
        focusRadius,
      );
      aura.addColorStop(
        0,
        inkRgba((ink.isDark ? 0.055 : 0.03) * state.cursor.presence),
      );
      aura.addColorStop(1, inkRgba(0));
      ctx.fillStyle = aura;
      ctx.fillRect(0, 0, state.w, state.h);
    }

    ctx.textBaseline = "middle";
    const focusLerp = 1 - Math.pow(1 - 0.14, dtScale);

    for (const drop of state.drops) {
      const px = drop.xNorm * state.w;
      const wordW = getWordWidth(drop.word, drop.size);

      if (!prefersReduced) {
        let targetFocus = 0;
        if (state.cursor.presence > 0.02) {
          const d = Math.hypot(
            px + wordW * 0.5 - state.cursor.x,
            drop.y - state.cursor.y,
          );
          if (d < focusRadius) {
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

      let displayWord = drop.word;
      if (drop.glitchTick > 1 && displayWord.length > 0) {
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

      const darkBoost = ink.isDark ? 0.07 : 0;
      const alpha = clamp(
        drop.baseAlpha + darkBoost + drop.focus * (ink.isDark ? 0.56 : 0.44),
        0,
        0.82,
      );

      ctx.font = `${drop.size}px ${MONO_FONT_FAMILY}`;
      ctx.fillStyle = inkRgba(alpha);
      ctx.fillText(displayWord, px, drop.y);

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
  };

  const tick = (timestamp: number) => {
    const dt =
      state.lastTimestamp > 0 ? timestamp - state.lastTimestamp : 16.667;
    state.lastTimestamp = timestamp;
    const dtScale = clamp(dt / 16.667, 0.4, 2.4);
    draw(dtScale);
    state.raf = requestAnimationFrame(tick);
  };

  const stop = () => {
    cancelAnimationFrame(state.raf);
    state.raf = 0;
    state.lastTimestamp = 0;
  };

  const start = () => {
    if (!state.raf) {
      state.lastTimestamp = 0;
      state.raf = requestAnimationFrame(tick);
    }
  };

  const themeObserver = new MutationObserver(() => {
    ink = resolveInk(canvas);
    if (prefersReduced && document.visibilityState !== "hidden") {
      draw(1);
    }
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });

  const onPointerMove = (event: PointerEvent) => {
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
      if (document.visibilityState !== "hidden") {
        draw(1);
      }
    } else if (document.visibilityState !== "hidden") {
      start();
    }
  };

  const onVisibility = () => {
    if (document.visibilityState === "hidden") stop();
    else if (prefersReduced) draw(1);
    else start();
  };

  const onResize = () => {
    resize();
    if (prefersReduced) draw(1);
  };

  const cleanup = () => {
    stop();
    themeObserver.disconnect();
    controller.abort();
  };

  browserWindow.__homeShellCodeRainBackgroundCleanup = cleanup;

  window.addEventListener("resize", onResize, {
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
