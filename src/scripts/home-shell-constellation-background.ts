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

type ConstellationParticle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseSpeed: number;
  r: number;
  tw: number;
  lit: number;
  major: boolean;
};

type ConstellationInk = {
  fg: { r: number; g: number; b: number };
  muted: { r: number; g: number; b: number };
  isDark: boolean;
};

type HoveredCardBounds = {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
};

type HomeShellConstellationWindow = Window & {
  __homeShellConstellationBackgroundCleanup?: () => void;
};

const CONSTELLATION_CANVAS_SELECTOR = ".constellation-bg__canvas";
const FRIEND_CARD_SELECTOR = "[data-friend-link-card]";
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";
const CHORD_BUCKET_COUNT = 8;
const MAX_CHORD_ALPHA = 0.72;

const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));

const hexToRgb = (value: string) => {
  const v = value.trim();
  if (!v) return null;

  if (v.startsWith("rgb")) {
    const m = v.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;

    const parts = m[1].split(",").map((s) => Number.parseFloat(s.trim()));
    if (parts.length < 3) return null;

    return { r: parts[0], g: parts[1], b: parts[2] };
  }

  if (v[0] !== "#") return null;

  const hex = v.slice(1);
  if (hex.length === 3) {
    const r = Number.parseInt(hex[0] + hex[0], 16);
    const g = Number.parseInt(hex[1] + hex[1], 16);
    const b = Number.parseInt(hex[2] + hex[2], 16);
    return { r, g, b };
  }

  if (hex.length === 6) {
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    return { r, g, b };
  }

  return null;
};

const resolveInk = (): ConstellationInk => {
  const isDark = document.documentElement.dataset.theme === "dark";
  const root = getComputedStyle(document.documentElement);
  const fg = hexToRgb(root.getPropertyValue("--fg")) ?? {
    r: isDark ? 255 : 17,
    g: isDark ? 255 : 17,
    b: isDark ? 255 : 17,
  };
  const muted = hexToRgb(root.getPropertyValue("--muted")) ?? fg;

  return { fg, muted, isDark };
};

export function cleanupHomeShellConstellationBackground() {
  const browserWindow = window as HomeShellConstellationWindow;
  browserWindow.__homeShellConstellationBackgroundCleanup?.();
  browserWindow.__homeShellConstellationBackgroundCleanup = undefined;
}

export function initHomeShellConstellationBackground() {
  cleanupHomeShellConstellationBackground();

  const canvas = document.querySelector(CONSTELLATION_CANVAS_SELECTOR);
  if (!(canvas instanceof HTMLCanvasElement)) return;

  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  const browserWindow = window as HomeShellConstellationWindow;
  const density = Number(canvas.dataset.density ?? "1");
  const maxDistance = Number(canvas.dataset.maxDistance ?? "140");
  const speed = Number(canvas.dataset.speed ?? "0.22");
  const reducedMedia = matchMedia(REDUCED_MOTION_MEDIA_QUERY);
  let prefersReduced = reducedMedia.matches;
  let perfTier = resolveBackgroundPerfTier();
  const controller = new AbortController();
  const supportsPath2D = typeof Path2D === "function";

  let ink = resolveInk();
  let fgPalette: AlphaPalette = createAlphaPalette(
    ink.fg.r,
    ink.fg.g,
    ink.fg.b,
    64,
  );
  let mutedPalette: AlphaPalette = createAlphaPalette(
    ink.muted.r,
    ink.muted.g,
    ink.muted.b,
    64,
  );
  let glowSprite = createRadialGlowSprite(
    ink.fg.r,
    ink.fg.g,
    ink.fg.b,
    64,
    0.3,
  );

  const rebuildInkAssets = () => {
    ink = resolveInk();
    fgPalette = createAlphaPalette(ink.fg.r, ink.fg.g, ink.fg.b, 64);
    mutedPalette = createAlphaPalette(
      ink.muted.r,
      ink.muted.g,
      ink.muted.b,
      64,
    );
    glowSprite = createRadialGlowSprite(ink.fg.r, ink.fg.g, ink.fg.b, 64, 0.3);
  };

  const state: {
    w: number;
    h: number;
    rectLeft: number;
    rectTop: number;
    particles: ConstellationParticle[];
    raf: number;
    t: number;
    pointer: {
      x: number;
      y: number;
      tx: number;
      ty: number;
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
    rectLeft: 0,
    rectTop: 0,
    particles: [],
    raf: 0,
    t: 0,
    pointer: {
      x: -1,
      y: -1,
      tx: -1,
      ty: -1,
      active: false,
      presence: 0,
    },
    hoveredCard: null,
    cachedCardBounds: null,
    cardFocus: { cx: 0, cy: 0, rx: 0, ry: 0, strength: 0 },
  };

  const pacer = createFramePacer(() => perfTier, {
    activeFps: 60,
    idleFps: 30,
    scrollFps: 20,
  });

  const makeParticle = (index: number): ConstellationParticle => {
    const angle = Math.random() * Math.PI * 2;
    const baseSpeed = (0.35 + Math.random() * 0.75) * speed;
    const major = index % 5 === 0;

    return {
      x: Math.random() * state.w,
      y: Math.random() * state.h,
      vx: Math.cos(angle) * baseSpeed,
      vy: Math.sin(angle) * baseSpeed,
      baseSpeed,
      r: major ? 3.2 + Math.random() * 1.4 : 1.9 + Math.random() * 1.4,
      tw: Math.random() * Math.PI * 2,
      lit: 0,
      major,
    };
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
      rx: rect.width * 0.5 + 20,
      ry: rect.height * 0.5 + 20,
    };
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
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    const compact = perfTier.mobile || perfTier.coarsePointer;
    const areaDivisor = compact ? 20000 : perfTier.lowPower ? 21000 : 18000;
    const minCount = compact ? 24 : 40;
    const maxCount = compact ? 48 : perfTier.lowPower ? 68 : 92;
    const baseCount = Math.floor((state.w * state.h) / areaDivisor);
    const count = clamp(Math.floor(baseCount * density), minCount, maxCount);
    while (state.particles.length < count) {
      state.particles.push(makeParticle(state.particles.length));
    }
    while (state.particles.length > count) {
      state.particles.pop();
    }

    if (state.hoveredCard) {
      refreshHoveredCardBounds();
    }
  };

  const drawGlow = (x: number, y: number, radius: number, alpha: number) => {
    if (alpha <= 0.005 || radius <= 0.5) return;
    if (glowSprite && typeof ctx.drawImage === "function") {
      const prevAlpha = ctx.globalAlpha;
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.drawImage(glowSprite, x - radius, y - radius, radius * 2, radius * 2);
      ctx.globalAlpha = prevAlpha;
      return;
    }

    if (
      typeof ctx.createRadialGradient === "function" &&
      typeof ctx.arc === "function"
    ) {
      const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
      glow.addColorStop(0, fgPalette.sample(alpha));
      glow.addColorStop(1, fgPalette.sample(0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const draw = (dtScale = 1) => {
    ctx.clearRect(0, 0, state.w, state.h);

    const maxD = maxDistance;
    const maxD2 = maxD * maxD;
    const invMaxD = 1 / Math.max(1, maxD);
    const cursorLinkMax = maxD * 1.15;
    const cursorLinkMax2 = cursorLinkMax * cursorLinkMax;
    const { isDark } = ink;

    if (!prefersReduced) {
      state.t += dtScale;

      if (state.pointer.active) {
        if (state.pointer.x < 0) {
          state.pointer.x = state.pointer.tx;
          state.pointer.y = state.pointer.ty;
        }
        const pLerp = 1 - Math.pow(1 - 0.22, dtScale);
        state.pointer.x += (state.pointer.tx - state.pointer.x) * pLerp;
        state.pointer.y += (state.pointer.ty - state.pointer.y) * pLerp;
        state.pointer.presence +=
          (1 - state.pointer.presence) * (1 - Math.pow(1 - 0.14, dtScale));
      } else {
        state.pointer.presence +=
          (0 - state.pointer.presence) * (1 - Math.pow(1 - 0.08, dtScale));
      }

      if (state.cachedCardBounds) {
        const b = state.cachedCardBounds;
        const cLerp = 1 - Math.pow(1 - 0.18, dtScale);
        if (state.cardFocus.strength < 0.02) {
          state.cardFocus.cx = b.cx;
          state.cardFocus.cy = b.cy;
          state.cardFocus.rx = b.rx;
          state.cardFocus.ry = b.ry;
        } else {
          state.cardFocus.cx += (b.cx - state.cardFocus.cx) * cLerp;
          state.cardFocus.cy += (b.cy - state.cardFocus.cy) * cLerp;
          state.cardFocus.rx += (b.rx - state.cardFocus.rx) * cLerp;
          state.cardFocus.ry += (b.ry - state.cardFocus.ry) * cLerp;
        }
        state.cardFocus.strength +=
          (1 - state.cardFocus.strength) * (1 - Math.pow(1 - 0.12, dtScale));
      } else {
        state.cardFocus.strength +=
          (0 - state.cardFocus.strength) * (1 - Math.pow(1 - 0.08, dtScale));
      }

      const litLerp = 1 - Math.pow(1 - 0.14, dtScale);
      const dampFactor = Math.pow(0.985, dtScale);
      const maxSpeed = Math.max(speed * 2.5, 0);

      for (const p of state.particles) {
        p.x += p.vx * dtScale;
        p.y += p.vy * dtScale;

        if (p.x < 0) {
          p.x = 0;
          p.vx *= -1;
        } else if (p.x > state.w) {
          p.x = state.w;
          p.vx *= -1;
        }

        if (p.y < 0) {
          p.y = 0;
          p.vy *= -1;
        } else if (p.y > state.h) {
          p.y = state.h;
          p.vy *= -1;
        }

        let targetLit = 0;
        if (state.pointer.active) {
          const dx = state.pointer.x - p.x;
          const dy = state.pointer.y - p.y;
          const d2 = dx * dx + dy * dy;
          if (d2 <= maxD2) {
            const d = Math.sqrt(d2);
            const proximity = 1 - d * invMaxD;
            const force = proximity * 0.018;
            p.vx += dx * force * 0.0009 * dtScale;
            p.vy += dy * force * 0.0009 * dtScale;
            targetLit = Math.max(targetLit, proximity * state.pointer.presence);
          }
        }

        if (state.cardFocus.strength > 0.02) {
          const ndx =
            (p.x - state.cardFocus.cx) / Math.max(1, state.cardFocus.rx * 1.4);
          const ndy =
            (p.y - state.cardFocus.cy) / Math.max(1, state.cardFocus.ry * 1.4);
          const ndSq = ndx * ndx + ndy * ndy;
          if (ndSq > 0.2704 && ndSq < 2.0164) {
            const nd = Math.sqrt(ndSq);
            targetLit = Math.max(
              targetLit,
              (1 - Math.abs(nd - 0.96) / 0.46) *
                0.92 *
                state.cardFocus.strength,
            );
          }
        }

        p.lit += (targetLit - p.lit) * litLerp;

        const currentSpeed = Math.hypot(p.vx, p.vy);
        const limit = Math.max(p.baseSpeed * 2.5, maxSpeed);
        if (currentSpeed > 1e-5) {
          const capped = Math.min(currentSpeed, limit);
          const nextSpeed = p.baseSpeed + (capped - p.baseSpeed) * dampFactor;
          const ratio = nextSpeed / currentSpeed;
          p.vx *= ratio;
          p.vy *= ratio;
        } else if (p.baseSpeed > 0) {
          p.vx = Math.cos(p.tw) * p.baseSpeed;
          p.vy = Math.sin(p.tw) * p.baseSpeed;
        }
      }
    }

    // Star-to-star constellation chords: batch into alpha buckets with Path2D when available
    ctx.lineWidth = 0.9;
    const particles = state.particles;
    const count = particles.length;
    if (supportsPath2D) {
      const buckets: Array<Path2D | null> = new Array(CHORD_BUCKET_COUNT).fill(
        null,
      );
      for (let i = 0; i < count; i++) {
        const a = particles[i];
        for (let j = i + 1; j < count; j++) {
          const b = particles[j];
          const dx = a.x - b.x;
          if (dx > maxD || dx < -maxD) continue;
          const dy = a.y - b.y;
          if (dy > maxD || dy < -maxD) continue;
          const d2 = dx * dx + dy * dy;
          if (d2 > maxD2) continue;

          const d = Math.sqrt(d2);
          const litBoost = Math.max(a.lit, b.lit) * 0.28;
          const alpha = clamp(
            (1 - d * invMaxD) * (0.32 + litBoost),
            0,
            MAX_CHORD_ALPHA,
          );
          const idx = Math.min(
            CHORD_BUCKET_COUNT - 1,
            Math.floor((alpha / MAX_CHORD_ALPHA) * CHORD_BUCKET_COUNT),
          );
          let path = buckets[idx];
          if (!path) {
            path = new Path2D();
            buckets[idx] = path;
          }
          path.moveTo(a.x, a.y);
          path.lineTo(b.x, b.y);
        }
      }
      for (let b = 0; b < CHORD_BUCKET_COUNT; b++) {
        const path = buckets[b];
        if (!path) continue;
        const bucketAlpha = ((b + 0.5) / CHORD_BUCKET_COUNT) * MAX_CHORD_ALPHA;
        ctx.strokeStyle = mutedPalette.sample(bucketAlpha);
        ctx.stroke(path);
      }
    } else {
      for (let i = 0; i < count; i++) {
        const a = particles[i];
        for (let j = i + 1; j < count; j++) {
          const b = particles[j];
          const dx = a.x - b.x;
          if (dx > maxD || dx < -maxD) continue;
          const dy = a.y - b.y;
          if (dy > maxD || dy < -maxD) continue;
          const d2 = dx * dx + dy * dy;
          if (d2 > maxD2) continue;

          const d = Math.sqrt(d2);
          const litBoost = Math.max(a.lit, b.lit) * 0.28;
          const alpha = clamp(
            (1 - d * invMaxD) * (0.32 + litBoost),
            0,
            MAX_CHORD_ALPHA,
          );
          ctx.strokeStyle = mutedPalette.sample(alpha);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
    }

    // Cursor Star-Bridge: single shared radial gradient + batched chord path
    if (!prefersReduced && state.pointer.presence > 0.03) {
      const px = state.pointer.x;
      const py = state.pointer.y;
      ctx.lineWidth = 1;
      if (supportsPath2D && typeof ctx.createRadialGradient === "function") {
        const bridgePath = new Path2D();
        let hasBridge = false;
        for (const p of particles) {
          const dx = p.x - px;
          if (dx > cursorLinkMax || dx < -cursorLinkMax) continue;
          const dy = p.y - py;
          if (dy > cursorLinkMax || dy < -cursorLinkMax) continue;
          const d2 = dx * dx + dy * dy;
          if (d2 > cursorLinkMax2) continue;
          bridgePath.moveTo(px, py);
          bridgePath.lineTo(p.x, p.y);
          hasBridge = true;
        }
        if (hasBridge) {
          const radial = ctx.createRadialGradient(
            px,
            py,
            0,
            px,
            py,
            cursorLinkMax,
          );
          radial.addColorStop(
            0,
            fgPalette.sample(state.pointer.presence * (isDark ? 0.52 : 0.42)),
          );
          radial.addColorStop(
            0.7,
            mutedPalette.sample(state.pointer.presence * (isDark ? 0.2 : 0.16)),
          );
          radial.addColorStop(1, mutedPalette.sample(0));
          ctx.strokeStyle = radial;
          ctx.stroke(bridgePath);
        }
      } else {
        for (const p of particles) {
          const dx = p.x - px;
          const dy = p.y - py;
          const d2 = dx * dx + dy * dy;
          if (d2 > cursorLinkMax2) continue;

          const d = Math.sqrt(d2);
          const fade = (1 - d / cursorLinkMax) * state.pointer.presence;
          ctx.strokeStyle = mutedPalette.sample(fade * 0.34);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }
      }

      // Soft optical ring around cursor node
      if (typeof ctx.arc === "function") {
        drawGlow(px, py, 16, state.pointer.presence * (isDark ? 0.24 : 0.16));
        ctx.strokeStyle = fgPalette.sample(
          state.pointer.presence * (isDark ? 0.36 : 0.28),
        );
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.arc(px, py, 4.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Needle-thin optical diffraction stars
    for (const p of particles) {
      const tw = (Math.sin(state.t * 0.02 + p.tw) + 1) / 2;
      const r = p.r * (0.76 + tw * 0.56) + p.lit * 2.2;
      const alpha = clamp(0.26 + tw * 0.34 + p.lit * 0.38, 0, 0.94);

      if (p.major || p.lit > 0.22) {
        drawGlow(p.x, p.y, r * 2.3, alpha * (isDark ? 0.34 : 0.2));
      }

      ctx.fillStyle = fgPalette.sample(alpha);
      ctx.beginPath();
      const inset = r * 0.14;
      ctx.moveTo(p.x, p.y - r);
      ctx.lineTo(p.x + inset, p.y - inset);
      ctx.lineTo(p.x + r, p.y);
      ctx.lineTo(p.x + inset, p.y + inset);
      ctx.lineTo(p.x, p.y + r);
      ctx.lineTo(p.x - inset, p.y + inset);
      ctx.lineTo(p.x - r, p.y);
      ctx.lineTo(p.x - inset, p.y - inset);
      ctx.closePath();
      ctx.fill();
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
    if (isDocumentBackgroundSuspended()) {
      stop();
      return;
    }

    const isInteractive =
      state.pointer.active ||
      state.pointer.presence > 0.02 ||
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

  const onMove = (event: PointerEvent) => {
    if (isTouchPointerEvent(event)) return;
    state.pointer.tx = event.clientX - state.rectLeft;
    state.pointer.ty = event.clientY - state.rectTop;
    state.pointer.active = true;
    const target = event.target;
    const nextCard =
      target && typeof (target as Element).closest === "function"
        ? (target as Element).closest(FRIEND_CARD_SELECTOR)
        : null;
    if (nextCard !== state.hoveredCard) {
      state.hoveredCard = nextCard;
      refreshHoveredCardBounds();
    }
  };

  const onLeave = () => {
    state.pointer.active = false;
    state.hoveredCard = null;
    state.cachedCardBounds = null;
  };

  const onReducedMotionChange = () => {
    prefersReduced = reducedMedia.matches;
    if (prefersReduced) {
      stop();
      state.pointer.active = false;
      state.hoveredCard = null;
      state.cachedCardBounds = null;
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
    // Without the animation loop nothing repaints the cleared bitmap.
    if (prefersReduced) draw(1);
  }, controller.signal);

  const cleanup = () => {
    stop();
    themeObserver.disconnect();
    controller.abort();
  };

  browserWindow.__homeShellConstellationBackgroundCleanup = cleanup;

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
  window.addEventListener("pointermove", onMove, {
    passive: true,
    signal: controller.signal,
  });
  window.addEventListener("pointerleave", onLeave, {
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
