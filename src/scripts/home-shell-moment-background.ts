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

type MomentStarTier = 1 | 2 | 3;
type MomentStarWing = "left" | "right";

type MomentStar = {
  wing: MomentStarWing;
  tier: MomentStarTier;
  rNorm: number;
  angle: number;
  omega: number;
  headWidth: number;
  coreRadius: number;
  restAlpha: number;
  restSpan: number;
  maxSpan: number;
  depth: number;
  phase: number;
  bloom: number;
  velBoost: number;
  ox: number;
  oy: number;
};

type MomentInk = {
  r: number;
  g: number;
  b: number;
  isDark: boolean;
};

type HoveredCardBounds = {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
};

type HomeShellMomentBackgroundWindow = Window & {
  __homeShellMomentBackgroundCleanup?: () => void;
};

const MOMENT_CANVAS_SELECTOR = ".moment-bg__canvas";
const MOMENT_CARD_SELECTOR = "[data-moment-card]";
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";

// Twin-wing 3D tilted celestial sphere projection parameters (2B: Tilted Deep-Sky)
const TILT_ROTATION = -0.34;
const TILT_COS = Math.cos(TILT_ROTATION);
const TILT_SIN = Math.sin(TILT_ROTATION);
const ELLIPSE_RATIO = 0.58;
const MAX_RIBBON_STEPS = 16;

// Preallocated scratch buffers so drawTaperedRibbon performs zero per-frame array allocations
const scratchLeftX = new Float32Array(MAX_RIBBON_STEPS + 1);
const scratchLeftY = new Float32Array(MAX_RIBBON_STEPS + 1);
const scratchRightX = new Float32Array(MAX_RIBBON_STEPS + 1);
const scratchRightY = new Float32Array(MAX_RIBBON_STEPS + 1);

// Precomputed taper width profiles (t^1.38) per step count to eliminate Math.pow in the inner loop
const taperTableCache = new Map<number, Float32Array>();
const getTaperTable = (steps: number): Float32Array => {
  let table = taperTableCache.get(steps);
  if (!table) {
    table = new Float32Array(steps + 1);
    for (let k = 0; k <= steps; k++) {
      table[k] = Math.pow(k / steps, 1.38);
    }
    taperTableCache.set(steps, table);
  }
  return table;
};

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

const resolveInk = (canvas: HTMLCanvasElement): MomentInk => {
  const isDark = document.documentElement.dataset.theme === "dark";
  const target = canvas.parentElement ?? document.documentElement;
  const cssInk = parseHexRgb(
    getComputedStyle(target).getPropertyValue("--moment-bg-ink"),
  );
  if (cssInk) {
    return { ...cssInk, isDark };
  }
  return isDark
    ? { r: 240, g: 245, b: 255, isDark: true }
    : { r: 18, g: 22, b: 31, isDark: false };
};

const makeStar = (
  index: number,
  total: number,
  speedScale: number,
): MomentStar => {
  // Split stars symmetrically across left and right tilted celestial wings so both side gutters stay rich.
  const wing: MomentStarWing = index % 2 === 0 ? "right" : "left";
  const wingIndex = Math.floor(index / 2);
  const wingTotal = Math.max(1, Math.ceil(total / 2));

  const majorCutoff = Math.max(5, Math.round(wingTotal * 0.16));
  const mediumCutoff = Math.round(wingTotal * 0.64);
  const tier: MomentStarTier =
    wingIndex < majorCutoff ? 1 : wingIndex < mediumCutoff ? 2 : 3;

  // Concentrate ~60% of orbits in the side-gutter band (0.045..0.38) and ~40% sweeping across the translucent gallery.
  const u = seeded(index * 13 + 1);
  const rNorm =
    u < 0.6
      ? 0.045 + Math.pow(u / 0.6, 0.92) * 0.34
      : 0.385 + ((u - 0.6) / 0.4) * 0.54;

  const restSpan =
    tier === 1
      ? 0.16 + seeded(index * 13 + 5) * 0.1
      : tier === 2
        ? 0.1 + seeded(index * 13 + 5) * 0.08
        : 0.035 + seeded(index * 13 + 5) * 0.025;

  return {
    wing,
    tier,
    rNorm,
    angle: seeded(index * 13 + 2) * Math.PI * 2,
    omega:
      (0.00024 + (1 - clamp(rNorm, 0, 1) * 0.45) * 0.00024) *
      (tier === 3 ? 0.72 : 1) *
      speedScale,
    headWidth: tier === 1 ? 1.5 : tier === 2 ? 1.05 : 0.62,
    coreRadius: tier === 1 ? 1.68 : tier === 2 ? 1.15 : 0.78,
    restAlpha: tier === 1 ? 0.62 : tier === 2 ? 0.44 : 0.26,
    restSpan,
    maxSpan:
      tier === 1
        ? 0.44 + seeded(index * 13 + 3) * 0.2
        : tier === 2
          ? 0.3 + seeded(index * 13 + 3) * 0.18
          : 0.12 + seeded(index * 13 + 3) * 0.08,
    depth: tier === 1 ? 1.18 : tier === 2 ? 0.78 : 0.36,
    phase: seeded(index * 13 + 4) * Math.PI * 2,
    bloom: 0,
    velBoost: 0,
    ox: 0,
    oy: 0,
  };
};

export function cleanupHomeShellMomentBackground() {
  const browserWindow = window as HomeShellMomentBackgroundWindow;
  browserWindow.__homeShellMomentBackgroundCleanup?.();
  browserWindow.__homeShellMomentBackgroundCleanup = undefined;
}

export function initHomeShellMomentBackground() {
  cleanupHomeShellMomentBackground();

  const canvas = document.querySelector(MOMENT_CANVAS_SELECTOR);
  if (!(canvas instanceof HTMLCanvasElement)) return;

  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  const browserWindow = window as HomeShellMomentBackgroundWindow;
  const density = clamp(Number(canvas.dataset.density ?? "1") || 1, 0.4, 2);
  const speedScale = clamp(Number(canvas.dataset.speed ?? "1") || 1, 0.2, 3);
  const reducedMedia = matchMedia(REDUCED_MOTION_MEDIA_QUERY);
  let prefersReduced = reducedMedia.matches;
  let perfTier = resolveBackgroundPerfTier();
  const controller = new AbortController();

  let ink = resolveInk(canvas);
  let inkPalette: AlphaPalette = createAlphaPalette(ink.r, ink.g, ink.b, 64);
  let glowSprite = createRadialGlowSprite(ink.r, ink.g, ink.b, 96, 0.3);

  const rebuildInkAssets = () => {
    ink = resolveInk(canvas);
    inkPalette = createAlphaPalette(ink.r, ink.g, ink.b, 64);
    glowSprite = createRadialGlowSprite(ink.r, ink.g, ink.b, 96, 0.3);
  };

  const state: {
    w: number;
    h: number;
    scale: number;
    rectLeft: number;
    rectTop: number;
    stars: MomentStar[];
    raf: number;
    elapsedFrames: number;
    introSweep: number;
    cursor: {
      x: number;
      y: number;
      tx: number;
      ty: number;
      smoothSpeed: number;
      active: boolean;
      presence: number;
    };
    hoveredCard: Element | null;
    cachedCardBounds: HoveredCardBounds | null;
    cardFocus: {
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
    stars: [],
    raf: 0,
    elapsedFrames: 0,
    introSweep: 0,
    cursor: {
      x: -999,
      y: -999,
      tx: -999,
      ty: -999,
      smoothSpeed: 0,
      active: false,
      presence: 0,
    },
    hoveredCard: null,
    cachedCardBounds: null,
    cardFocus: {
      cx: 0,
      cy: 0,
      rx: 0,
      ry: 0,
      strength: 0,
    },
  };

  const pacer = createFramePacer(() => perfTier, {
    activeFps: 60,
    idleFps: 30,
    scrollFps: 20,
  });

  const isOverlaySuspended = () => {
    const dialog = document.querySelector?.(".moment-studio-dialog[open]");
    return Boolean(dialog);
  };

  const isSuspended = () => isDocumentBackgroundSuspended(isOverlaySuspended);

  const inkRgba = (alpha: number) => inkPalette.sample(alpha);

  const drawGlow = (x: number, y: number, radius: number, alpha: number) => {
    if (alpha <= 0.004 || radius <= 0.5) return;
    if (glowSprite && typeof ctx.drawImage === "function") {
      const prevAlpha = ctx.globalAlpha;
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.drawImage(glowSprite, x - radius, y - radius, radius * 2, radius * 2);
      ctx.globalAlpha = prevAlpha;
      return;
    }

    if (typeof ctx.createRadialGradient === "function") {
      const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
      glow.addColorStop(0, inkRgba(alpha));
      glow.addColorStop(0.45, inkRgba(alpha * 0.3));
      glow.addColorStop(1, inkRgba(0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const refreshHoveredCardBounds = () => {
    if (
      !state.hoveredCard ||
      typeof state.hoveredCard.getBoundingClientRect !== "function"
    ) {
      state.cachedCardBounds = null;
      return;
    }
    const rect = state.hoveredCard.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      state.cachedCardBounds = null;
      return;
    }
    state.cachedCardBounds = {
      cx: rect.left - state.rectLeft + rect.width * 0.5,
      cy: rect.top - state.rectTop + rect.height * 0.5,
      rx: rect.width * 0.5 + 18,
      ry: rect.height * 0.5 + 18,
    };
  };

  const rebuildStars = (targetCount: number) => {
    state.stars = Array.from({ length: targetCount }, (_, index) =>
      makeStar(index, targetCount, speedScale),
    );
  };

  const resize = () => {
    perfTier = resolveBackgroundPerfTier();
    const rect = canvas.getBoundingClientRect();
    state.rectLeft = rect.left ?? 0;
    state.rectTop = rect.top ?? 0;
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
    const areaDivisor = compact ? 19000 : perfTier.lowPower ? 20000 : 16500;
    const minCount = compact ? 30 : perfTier.lowPower ? 40 : 52;
    const maxCount = compact ? 56 : perfTier.lowPower ? 72 : 104;
    const baseCount = Math.round((state.w * state.h) / areaDivisor);
    const nextCount = clamp(
      Math.round(baseCount * density),
      minCount,
      maxCount,
    );
    if (
      Math.abs(state.stars.length - nextCount) >= 6 ||
      state.stars.length === 0
    ) {
      rebuildStars(nextCount);
    }

    if (state.hoveredCard) {
      refreshHoveredCardBounds();
    }
  };

  const drawDiffractionStar = (
    x: number,
    y: number,
    spikeRadius: number,
    coreRadius: number,
    alpha: number,
    withBloom: boolean,
  ) => {
    if (alpha <= 0.005) return;

    if (withBloom) {
      drawGlow(x, y, spikeRadius * 2.5, alpha * (ink.isDark ? 0.42 : 0.24));
    }

    const inset = spikeRadius * 0.125;
    ctx.fillStyle = inkRgba(alpha);
    ctx.beginPath();
    ctx.moveTo(x, y - spikeRadius);
    ctx.lineTo(x + inset, y - inset);
    ctx.lineTo(x + spikeRadius, y);
    ctx.lineTo(x + inset, y + inset);
    ctx.lineTo(x, y + spikeRadius);
    ctx.lineTo(x - inset, y + inset);
    ctx.lineTo(x - spikeRadius, y);
    ctx.lineTo(x - inset, y - inset);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = inkRgba(Math.min(1, alpha * 1.35));
    ctx.beginPath();
    ctx.arc(x, y, coreRadius, 0, Math.PI * 2);
    ctx.fill();
  };

  const drawTaperedRibbon = (
    poleX: number,
    poleY: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    aTail: number,
    aHead: number,
    headHalfWidth: number,
    ox: number,
    oy: number,
    hx: number,
    hy: number,
    peakAlpha: number,
    steps: number,
  ) => {
    const safeSteps = clamp(steps, 3, MAX_RIBBON_STEPS);
    const span = aHead - aTail;
    if (peakAlpha <= 0.004 || span <= 0.001) return;

    const taper = getTaperTable(safeSteps);
    const stepAngle = span / safeSteps;
    const cosStep = Math.cos(stepAngle);
    const sinStep = Math.sin(stepAngle);
    let c = Math.cos(aTail);
    let s = Math.sin(aTail);

    for (let k = 0; k <= safeSteps; k++) {
      const t = k / safeSteps;
      const baseX = poleX + c * ax + s * bx;
      const baseY = poleY + c * ay + s * by;
      const weight = 0.35 + 0.65 * t;
      const px = baseX + ox * weight;
      const py = baseY + oy * weight;

      // Exact analytical tangent vector of the tilted ellipse at angle a
      const tx = -s * ax + c * bx;
      const ty = -s * ay + c * by;
      const halfW = headHalfWidth * taper[k];
      const invLen = halfW / Math.max(1e-4, Math.hypot(tx, ty));
      const nx = -ty * invLen;
      const ny = tx * invLen;

      scratchLeftX[k] = px + nx;
      scratchLeftY[k] = py + ny;
      scratchRightX[k] = px - nx;
      scratchRightY[k] = py - ny;

      const nextC = c * cosStep - s * sinStep;
      s = s * cosStep + c * sinStep;
      c = nextC;
    }

    if (typeof ctx.createLinearGradient === "function") {
      const grad = ctx.createLinearGradient(
        scratchLeftX[0],
        scratchLeftY[0],
        hx,
        hy,
      );
      grad.addColorStop(0, inkRgba(0));
      grad.addColorStop(0.55, inkRgba(peakAlpha * 0.48));
      grad.addColorStop(1, inkRgba(peakAlpha));
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = inkRgba(peakAlpha * 0.55);
    }

    ctx.beginPath();
    ctx.moveTo(scratchLeftX[0], scratchLeftY[0]);
    for (let k = 1; k <= safeSteps; k++) {
      ctx.lineTo(scratchLeftX[k], scratchLeftY[k]);
    }
    for (let k = safeSteps; k >= 0; k--) {
      ctx.lineTo(scratchRightX[k], scratchRightY[k]);
    }
    ctx.closePath();
    ctx.fill();
  };

  const draw = (dtScale = 1) => {
    ctx.clearRect(0, 0, state.w, state.h);

    // Twin asymmetric celestial poles anchored in the two side gutters
    const rightPoleX = state.w * 0.91;
    const rightPoleY = state.h * 0.2;
    const leftPoleX = state.w * 0.09;
    const leftPoleY = state.h * 0.8;

    const maxDim = Math.max(state.w, state.h);
    const diag = Math.hypot(state.w, state.h);
    const hoverRadius = clamp(Math.min(state.w, state.h) * 0.26, 160, 245);
    const hoverRadiusSq = hoverRadius * hoverRadius;

    if (!prefersReduced) {
      state.elapsedFrames += dtScale;

      if (state.cursor.active) {
        if (state.cursor.x < -500) {
          state.cursor.x = state.cursor.tx;
          state.cursor.y = state.cursor.ty;
        }
        const lerp = 1 - Math.pow(1 - 0.16, dtScale);
        const nx = state.cursor.x + (state.cursor.tx - state.cursor.x) * lerp;
        const ny = state.cursor.y + (state.cursor.ty - state.cursor.y) * lerp;
        const instSpeed =
          Math.hypot(nx - state.cursor.x, ny - state.cursor.y) /
          Math.max(0.5, dtScale);
        const speedLerp = 1 - Math.pow(1 - 0.12, dtScale);
        state.cursor.smoothSpeed +=
          (Math.min(1.5, instSpeed / 12) - state.cursor.smoothSpeed) *
          speedLerp;
        state.cursor.x = nx;
        state.cursor.y = ny;
        state.cursor.presence +=
          (1 - state.cursor.presence) * (1 - Math.pow(1 - 0.1, dtScale));
      } else {
        state.cursor.presence +=
          (0 - state.cursor.presence) * (1 - Math.pow(1 - 0.06, dtScale));
        state.cursor.smoothSpeed *= Math.pow(0.92, dtScale);
      }

      if (state.cachedCardBounds) {
        const bounds = state.cachedCardBounds;
        const focusLerp = 1 - Math.pow(1 - 0.18, dtScale);
        if (state.cardFocus.strength < 0.02) {
          state.cardFocus.cx = bounds.cx;
          state.cardFocus.cy = bounds.cy;
          state.cardFocus.rx = bounds.rx;
          state.cardFocus.ry = bounds.ry;
        } else {
          state.cardFocus.cx += (bounds.cx - state.cardFocus.cx) * focusLerp;
          state.cardFocus.cy += (bounds.cy - state.cardFocus.cy) * focusLerp;
          state.cardFocus.rx += (bounds.rx - state.cardFocus.rx) * focusLerp;
          state.cardFocus.ry += (bounds.ry - state.cardFocus.ry) * focusLerp;
        }
        state.cardFocus.strength +=
          (1 - state.cardFocus.strength) * (1 - Math.pow(1 - 0.1, dtScale));
      } else {
        state.cardFocus.strength +=
          (0 - state.cardFocus.strength) * (1 - Math.pow(1 - 0.07, dtScale));
      }

      if (state.introSweep < 1.35) {
        state.introSweep += 0.014 * dtScale;
      }
    }

    // Twin subtle atmospheric side-wing whispers via cached glow sprite
    const poleGlowR = maxDim * 0.42;
    drawGlow(rightPoleX, rightPoleY, poleGlowR, ink.isDark ? 0.07 : 0.036);
    drawGlow(leftPoleX, leftPoleY, poleGlowR, ink.isDark ? 0.065 : 0.034);
    if (!prefersReduced && state.cursor.presence > 0.02) {
      drawGlow(
        state.cursor.x,
        state.cursor.y,
        hoverRadius,
        (ink.isDark ? 0.055 : 0.03) * state.cursor.presence,
      );
    }

    const parallaxX =
      !prefersReduced && state.cursor.presence > 0.01
        ? (state.cursor.x / Math.max(1, state.w) - 0.5) *
          -28 *
          state.cursor.presence
        : 0;
    const parallaxY =
      !prefersReduced && state.cursor.presence > 0.01
        ? (state.cursor.y / Math.max(1, state.h) - 0.5) *
          -18 *
          state.cursor.presence
        : 0;

    // Anchor diffraction stars in both side wings
    const anchorAlpha = ink.isDark ? 0.72 : 0.58;
    drawDiffractionStar(
      rightPoleX + parallaxX * 0.4,
      rightPoleY + parallaxY * 0.4,
      6.4,
      1.55,
      anchorAlpha,
      true,
    );
    drawDiffractionStar(
      leftPoleX + parallaxX * 0.4,
      leftPoleY + parallaxY * 0.4,
      5.8,
      1.4,
      anchorAlpha * 0.92,
      true,
    );

    const sweepActive = !prefersReduced && state.introSweep < 1.2;
    const rightSweepY = state.h * (0.1 + state.introSweep * 0.72);
    const leftSweepY = state.h * (0.9 - state.introSweep * 0.72);
    const sweepRadius = hoverRadius * 0.92;
    const sweepRadiusSq = sweepRadius * sweepRadius;

    const springLerp = 1 - Math.pow(1 - 0.1, dtScale);
    const attackLerp = 1 - Math.pow(1 - 0.14, dtScale);
    const decayFactor = Math.pow(0.985, dtScale);
    const themeContrast = ink.isDark ? 1.12 : 0.98;
    const degrade = pacer.getDegradeLevel();
    const longRibbonSteps =
      perfTier.mobile || perfTier.lowPower || degrade > 0 ? 8 : 12;
    const shortRibbonSteps =
      perfTier.mobile || perfTier.lowPower || degrade > 0 ? 5 : 7;
    const cullMargin = 48;
    const invW = 1 / Math.max(1, state.w);

    for (const st of state.stars) {
      if (!prefersReduced) {
        st.angle += st.omega * (1 + st.bloom * 0.6) * dtScale;
      }

      const orbitR = st.rNorm * diag * 0.86;
      const majorR = orbitR * 1.12;
      const minorR = majorR * ELLIPSE_RATIO;
      const ax = majorR * TILT_COS;
      const ay = majorR * TILT_SIN;
      const bx = -minorR * TILT_SIN;
      const by = minorR * TILT_COS;

      const basePoleX = st.wing === "right" ? rightPoleX : leftPoleX;
      const basePoleY = st.wing === "right" ? rightPoleY : leftPoleY;
      const pPoleX = basePoleX + parallaxX * st.depth;
      const pPoleY = basePoleY + parallaxY * st.depth;
      const cosHead = Math.cos(st.angle);
      const sinHead = Math.sin(st.angle);
      const baseX = pPoleX + cosHead * ax + sinHead * bx;
      const baseY = pPoleY + cosHead * ay + sinHead * by;

      if (!prefersReduced) {
        let trigger = 0;
        let targetOx = 0;
        let targetOy = 0;

        if (state.cursor.presence > 0.01) {
          const dx = baseX - state.cursor.x;
          const dy = baseY - state.cursor.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < hoverRadiusSq) {
            const dist = Math.sqrt(distSq);
            const falloff =
              Math.pow(1 - dist / hoverRadius, 1.2) * state.cursor.presence;
            trigger = Math.max(trigger, falloff);
            const pull =
              Math.sin((1 - dist / hoverRadius) * Math.PI) *
              5.5 *
              state.cursor.presence;
            if (dist > 1) {
              targetOx = (dx / dist) * pull * 0.55;
              targetOy = (dy / dist) * pull * 0.55;
            }
          }
        }

        if (state.cardFocus.strength > 0.02) {
          const ndx =
            (baseX - state.cardFocus.cx) /
            Math.max(1, state.cardFocus.rx * 1.32);
          const ndy =
            (baseY - state.cardFocus.cy) /
            Math.max(1, state.cardFocus.ry * 1.32);
          const ndSq = ndx * ndx + ndy * ndy;
          if (ndSq > 0.3025 && ndSq < 2.1025) {
            const nd = Math.sqrt(ndSq);
            const ringBell =
              (1 - Math.abs(nd - 1) / 0.45) * 0.95 * state.cardFocus.strength;
            trigger = Math.max(trigger, ringBell);
          }
        }

        if (sweepActive && st.tier <= 2) {
          const sweepX = st.wing === "right" ? state.w * 0.88 : state.w * 0.12;
          const sweepY = st.wing === "right" ? rightSweepY : leftSweepY;
          const sdx = baseX - sweepX;
          const sdy = baseY - sweepY;
          const sdSq = sdx * sdx + sdy * sdy;
          if (sdSq < sweepRadiusSq) {
            trigger = Math.max(
              trigger,
              (1 - Math.sqrt(sdSq) / sweepRadius) * 0.72,
            );
          }
        }

        st.ox += (targetOx - st.ox) * springLerp;
        st.oy += (targetOy - st.oy) * springLerp;

        if (trigger > st.bloom) {
          st.bloom += (trigger - st.bloom) * attackLerp;
        } else {
          st.bloom *= decayFactor;
        }

        const targetVel = state.cursor.smoothSpeed * trigger;
        st.velBoost += (targetVel - st.velBoost) * springLerp;
      } else {
        st.bloom = 0;
        st.velBoost = 0;
        st.ox = 0;
        st.oy = 0;
      }

      const hx = baseX + st.ox;
      const hy = baseY + st.oy;
      const activeSpan =
        st.restSpan + st.bloom * st.maxSpan * (1 + st.velBoost * 0.62);
      const headVisible =
        hx >= -cullMargin &&
        hx <= state.w + cullMargin &&
        hy >= -cullMargin &&
        hy <= state.h + cullMargin;

      const wantsRibbon = st.tier <= 2 || st.bloom > 0.05;
      let ribbonVisible = headVisible;
      if (!headVisible && wantsRibbon) {
        const aTail = st.angle - activeSpan;
        const aMid = st.angle - activeSpan * 0.5;
        const tailX = pPoleX + Math.cos(aTail) * ax + Math.sin(aTail) * bx;
        const tailY = pPoleY + Math.cos(aTail) * ay + Math.sin(aTail) * by;
        const midX = pPoleX + Math.cos(aMid) * ax + Math.sin(aMid) * bx;
        const midY = pPoleY + Math.cos(aMid) * ay + Math.sin(aMid) * by;
        ribbonVisible =
          (tailX >= -cullMargin &&
            tailX <= state.w + cullMargin &&
            tailY >= -cullMargin &&
            tailY <= state.h + cullMargin) ||
          (midX >= -cullMargin &&
            midX <= state.w + cullMargin &&
            midY >= -cullMargin &&
            midY <= state.h + cullMargin);
      }

      if (!headVisible && !ribbonVisible) continue;

      // Gentle luminance lift in the two side margins (<24% and >76%)
      const xRatio = baseX * invW;
      const distFromCenter = Math.abs(xRatio - 0.5) * 2;
      const sideLift = 1 + clamp((distFromCenter - 0.44) / 0.56, 0, 1) * 0.24;

      if (wantsRibbon && ribbonVisible) {
        const ribbonAlpha = Math.min(
          0.92,
          (st.restAlpha * 0.58 + st.bloom * (st.tier === 1 ? 0.56 : 0.46)) *
            themeContrast *
            sideLift,
        );
        drawTaperedRibbon(
          pPoleX,
          pPoleY,
          ax,
          ay,
          bx,
          by,
          st.angle - activeSpan,
          st.angle,
          st.headWidth * (0.82 + st.bloom * 0.48),
          st.ox,
          st.oy,
          hx,
          hy,
          ribbonAlpha,
          activeSpan > 0.14 ? longRibbonSteps : shortRibbonSteps,
        );
      }

      if (!headVisible) continue;

      const twinkle = prefersReduced
        ? 0.9
        : 0.78 + 0.22 * Math.sin(state.elapsedFrames * 0.026 + st.phase);
      const starAlpha = Math.min(
        0.96,
        (st.restAlpha + st.bloom * 0.45) * themeContrast * sideLift * twinkle,
      );

      if (st.tier === 1 || (st.tier === 2 && st.bloom > 0.2)) {
        const spikeR = (st.tier === 1 ? 5.8 : 3.8) + st.bloom * 3.1;
        drawDiffractionStar(
          hx,
          hy,
          spikeR,
          st.coreRadius + st.bloom * 0.35,
          starAlpha,
          st.bloom > 0.14 || st.tier === 1,
        );
      } else {
        ctx.fillStyle = inkRgba(starAlpha);
        ctx.beginPath();
        ctx.arc(hx, hy, st.coreRadius + st.bloom * 0.32, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  };

  const scrollTracker = createScrollActivityTracker(controller.signal, {
    shouldTick: () => state.hoveredCard !== null,
    onScrollTick: () => {
      if (state.hoveredCard) refreshHoveredCardBounds();
    },
  });

  const stop = () => {
    cancelAnimationFrame(state.raf);
    state.raf = 0;
    pacer.reset();
  };

  const tick = (timestamp: number) => {
    if (isSuspended()) {
      stop();
      return;
    }

    const isInteractive =
      state.introSweep < 1.2 ||
      state.cursor.active ||
      state.cursor.presence > 0.02 ||
      state.cardFocus.strength > 0.02;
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
    if (!state.raf && !prefersReduced && !isSuspended()) {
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
    if (isSuspended()) {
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

  const updateHoveredCardFromTarget = (target: EventTarget | null) => {
    const nextCard =
      target && typeof (target as Element).closest === "function"
        ? (target as Element).closest(MOMENT_CARD_SELECTOR)
        : null;
    if (nextCard !== state.hoveredCard) {
      state.hoveredCard = nextCard;
      refreshHoveredCardBounds();
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (isTouchPointerEvent(event)) return;
    state.cursor.tx = event.clientX - state.rectLeft;
    state.cursor.ty = event.clientY - state.rectTop;
    state.cursor.active = true;
    updateHoveredCardFromTarget(event.target);
  };

  const onPointerLeave = () => {
    state.cursor.active = false;
    state.hoveredCard = null;
    state.cachedCardBounds = null;
  };

  const onReducedMotionChange = () => {
    prefersReduced = reducedMedia.matches;
    if (prefersReduced) {
      stop();
      state.cursor.active = false;
      state.hoveredCard = null;
      state.cachedCardBounds = null;
      if (!isSuspended()) {
        draw(1);
      }
    } else if (!isSuspended()) {
      start();
    }
  };

  const onVisibility = () => {
    if (isSuspended()) stop();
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

  browserWindow.__homeShellMomentBackgroundCleanup = cleanup;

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
