type ContentBgInk = {
  r: number;
  g: number;
  b: number;
  isDark: boolean;
};

type HomeShellContentBackgroundWindow = Window & {
  __homeShellContentBackgroundCleanup?: () => void;
};

const CONTENT_CANVAS_SELECTOR = ".content-bg__canvas";
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";
const IDLE_HOLD_FRAMES = 48; // ~0.8s after cursor stops before fading softly to 0% CPU sleep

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
  const dpr = () => Math.min(2, window.devicePixelRatio || 1);
  const controller = new AbortController();

  let ink = resolveInk(canvas);

  const state = {
    w: 0,
    h: 0,
    rectLeft: 0,
    rectTop: 0,
    grid: 24,
    major: 120,
    gridOriginX: 0,
    majorOriginX: 0,
    marginLineX: 64,
    raf: 0,
    lastTimestamp: 0,
    idleCountdown: 0,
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

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const scale = dpr();
    state.rectLeft = rect.left ?? 0;
    state.rectTop = rect.top ?? 0;
    state.w = Math.max(1, Math.floor(rect.width));
    state.h = Math.max(1, Math.floor(rect.height));
    canvas.width = Math.floor(state.w * scale);
    canvas.height = Math.floor(state.h * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    syncGridMetrics();
  };

  const drawFourPointStar = (
    x: number,
    y: number,
    radius: number,
    alpha: number,
    withHalo: boolean,
  ) => {
    if (alpha <= 0.005) return;
    if (withHalo && typeof ctx.createRadialGradient === "function") {
      const glow = ctx.createRadialGradient(x, y, 0, x, y, radius * 2.3);
      glow.addColorStop(0, inkRgba(alpha * (ink.isDark ? 0.34 : 0.2)));
      glow.addColorStop(1, inkRgba(0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, radius * 2.3, 0, Math.PI * 2);
      ctx.fill();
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

  const drawFrame = (dtScale: number) => {
    ctx.clearRect(0, 0, state.w, state.h);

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
      return false; // Signal loop to sleep at 0% CPU
    }

    const p = state.cursor.presence;
    const spotRadius = clamp(Math.min(state.w, state.h) * 0.2, 138, 188);

    // Subtle drafting lamp spotlight
    if (typeof ctx.createRadialGradient === "function") {
      const spot = ctx.createRadialGradient(
        state.cursor.x,
        state.cursor.y,
        0,
        state.cursor.x,
        state.cursor.y,
        spotRadius,
      );
      spot.addColorStop(0, inkRgba((ink.isDark ? 0.055 : 0.035) * p));
      spot.addColorStop(1, inkRgba(0));
      ctx.fillStyle = spot;
      ctx.fillRect(0, 0, state.w, state.h);
    }

    // Illuminate pixel-aligned CSS grid intersections inside spotlight radius
    const grid = state.grid;
    const major = state.major;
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

    ctx.lineWidth = 1;
    for (let k = minK; k <= maxK; k++) {
      const gx = state.gridOriginX + k * grid;
      if (gx < 0 || gx > state.w) continue;
      const isMajorCol =
        Math.abs(positiveMod(gx - state.majorOriginX, major)) < 0.75 ||
        Math.abs(positiveMod(gx - state.majorOriginX, major) - major) < 0.75;

      for (let row = minRow; row <= maxRow; row++) {
        const gy = row * grid;
        const dist = Math.hypot(gx - state.cursor.x, gy - state.cursor.y);
        if (dist >= spotRadius) continue;

        const falloff = Math.pow(1 - dist / spotRadius, 1.55) * p;
        const isMajorNode = isMajorCol && row % Math.round(major / grid) === 0;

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
          ctx.strokeStyle = inkRgba(falloff * (ink.isDark ? 0.4 : 0.32));
          ctx.beginPath();
          ctx.moveTo(gx + 0.5 - arm, gy + 0.5);
          ctx.lineTo(gx + 0.5 + arm, gy + 0.5);
          ctx.moveTo(gx + 0.5, gy + 0.5 - arm);
          ctx.lineTo(gx + 0.5, gy + 0.5 + arm);
          ctx.stroke();
        }
      }
    }

    // Left margin-line vernier T-square tick gliding smoothly along cursor Y
    if (state.marginLineX > 8 && state.marginLineX < state.w * 0.4) {
      const my = state.cursor.y;
      ctx.strokeStyle = inkRgba(0.48 * p);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(state.marginLineX - 7, my);
      ctx.lineTo(state.marginLineX + 8, my);
      ctx.stroke();
      drawFourPointStar(state.marginLineX + 0.5, my, 3.6, 0.56 * p, false);
    }

    return true;
  };

  const stop = () => {
    if (state.raf) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
      state.lastTimestamp = 0;
    }
  };

  const tick = (timestamp: number) => {
    const dt =
      state.lastTimestamp > 0 ? timestamp - state.lastTimestamp : 16.667;
    state.lastTimestamp = timestamp;
    const dtScale = clamp(dt / 16.667, 0.4, 2.4);
    const keepRunning = drawFrame(dtScale);
    if (
      keepRunning &&
      !prefersReduced &&
      document.visibilityState !== "hidden"
    ) {
      state.raf = requestAnimationFrame(tick);
    } else {
      state.raf = 0;
      state.lastTimestamp = 0;
    }
  };

  const wake = () => {
    if (prefersReduced || document.visibilityState === "hidden") return;
    if (!state.raf) {
      state.lastTimestamp = 0;
      state.raf = requestAnimationFrame(tick);
    }
  };

  const themeObserver = new MutationObserver(() => {
    ink = resolveInk(canvas);
    if (state.cursor.presence > 0.01 && !prefersReduced) {
      wake();
    }
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });

  const onPointerMove = (event: PointerEvent) => {
    if (prefersReduced) return;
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
      ctx.clearRect(0, 0, state.w, state.h);
    }
  };

  const onVisibility = () => {
    if (document.visibilityState === "hidden") {
      stop();
    }
  };

  const onResize = () => {
    resize();
    if (state.cursor.presence > 0.01 && !prefersReduced) {
      wake();
    }
  };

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
  resize();
}
