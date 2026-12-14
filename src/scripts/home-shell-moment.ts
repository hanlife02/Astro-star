type HomeShellMomentWindow = Window & {
  __homeShellMomentGalleryCleanup?: () => void;
};

interface MomentLightboxMeta {
  id?: string;
  removable?: boolean;
  title?: string;
  caption?: string;
  dateIso?: string;
  timestamp?: string;
  location?: string;
  coordinates?: string;
  altitude?: string;
  device?: string;
  lens?: string;
  iso?: string;
  focalLength?: string;
  ev?: string;
  aperture?: string;
  shutter?: string;
  megapixels?: string;
  dimensions?: string;
  format?: string;
  fileSize?: string;
  colorSpace?: string;
  badges?: string[];
  album?: string;
  featured?: boolean;
}

const LIGHTBOX_ID = "moment-lightbox";
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";
const MIN_MASONRY_DISPLAY_RATIO = 0.6;
const MAX_MASONRY_DISPLAY_RATIO = 2.6;
const SMALL_IMAGE_THRESHOLD_PX = 520;
const SMALL_IMAGE_MAX_UPSCALE = 1.25;

let closeLightboxTimer = 0;
let lastFocusedElement: HTMLElement | null = null;

function readOrderIndex(element: HTMLElement, fallback: number): number {
  const raw = element.dataset?.momentOrder;
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function addClassToken(element: HTMLElement, token: string) {
  if (element.classList && typeof element.classList.add === "function") {
    element.classList.add(token);
    return;
  }
  const existing = (element.className || "").split(/\s+/).filter(Boolean);
  if (!existing.includes(token)) {
    element.className = [...existing, token].join(" ");
  }
}

function hydrateAutoRatioCard(card: HTMLElement, img: HTMLImageElement) {
  const naturalW = Number(img.naturalWidth || 0);
  const naturalH = Number(img.naturalHeight || 0);
  if (naturalW <= 0 || naturalH <= 0) return;

  const rawRatio = naturalW / naturalH;
  const clamped = Number(
    Math.min(
      MAX_MASONRY_DISPLAY_RATIO,
      Math.max(MIN_MASONRY_DISPLAY_RATIO, rawRatio),
    ).toFixed(4),
  );

  card.style?.setProperty?.("--moment-aspect", String(clamped));
  if (rawRatio < MIN_MASONRY_DISPLAY_RATIO - 1e-4) {
    addClassToken(card, "moment-card--tall-clamped");
  }
  if (naturalW < SMALL_IMAGE_THRESHOLD_PX) {
    card.style?.setProperty?.(
      "--moment-max-img-w",
      `${Math.round(naturalW * SMALL_IMAGE_MAX_UPSCALE)}px`,
    );
    addClassToken(card, "moment-card--matte");
  }
  card.removeAttribute("data-moment-auto-ratio");
  delete card.dataset.momentAutoRatio;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia(REDUCED_MOTION_MEDIA_QUERY).matches
  );
}

function parseTriggerMeta(trigger: HTMLButtonElement): MomentLightboxMeta {
  const raw = trigger.dataset.momentMeta;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as MomentLightboxMeta;
      }
    } catch {}
  }

  return {
    title: trigger.dataset.momentTitle,
    caption: trigger.dataset.momentCaption,
    timestamp: trigger.dataset.momentDate,
    location: trigger.dataset.momentLocation,
    device: trigger.dataset.momentCamera,
    album: trigger.dataset.momentAlbum,
    featured: trigger.dataset.momentFeatured === "true",
  };
}

function clearElement(node: HTMLElement) {
  while (node.children.length > 0) {
    node.children[0].remove();
  }
  node.textContent = "";
}

function createLightbox() {
  const existing = document.getElementById(LIGHTBOX_ID);
  if (existing instanceof HTMLElement) return existing;

  const lightbox = document.createElement("div");
  lightbox.id = LIGHTBOX_ID;
  lightbox.className = "moment-lightbox";
  lightbox.hidden = true;
  lightbox.setAttribute("role", "dialog");
  lightbox.setAttribute("aria-modal", "true");
  lightbox.setAttribute("aria-labelledby", "moment-lightbox-title");

  const backdrop = document.createElement("button");
  backdrop.type = "button";
  backdrop.className = "moment-lightbox-backdrop";
  backdrop.setAttribute("aria-label", "Close photo viewer");
  backdrop.dataset.momentLightboxClose = "true";

  const top = document.createElement("div");
  top.className = "moment-lightbox-top";

  const counter = document.createElement("div");
  counter.className = "moment-lightbox-counter";

  const star = document.createElement("span");
  star.className = "moment-star";
  star.hidden = true;
  star.setAttribute("aria-hidden", "true");
  star.dataset.momentLightboxStar = "true";

  const counterText = document.createElement("span");
  counterText.dataset.momentLightboxCounterText = "true";

  const topTimestamp = document.createElement("span");
  topTimestamp.className = "moment-lightbox-top-time";
  topTimestamp.hidden = true;
  topTimestamp.dataset.momentLightboxTopTime = "true";

  counter.append(star, counterText, topTimestamp);

  const actions = document.createElement("div");
  actions.className = "moment-lightbox-actions";

  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "moment-lightbox-delete";
  deleteButton.hidden = true;
  deleteButton.setAttribute("aria-label", "Delete uploaded photo");
  deleteButton.dataset.momentLightboxDelete = "true";
  deleteButton.textContent = "Delete";

  const infoButton = document.createElement("button");
  infoButton.type = "button";
  infoButton.className = "moment-lightbox-info-toggle";
  infoButton.setAttribute("aria-label", "Toggle photo info");
  infoButton.setAttribute("aria-pressed", "true");
  infoButton.dataset.momentLightboxInfoToggle = "true";

  const infoIcon = document.createElement("span");
  infoIcon.className = "moment-lightbox-info-icon";
  infoIcon.setAttribute("aria-hidden", "true");
  infoIcon.textContent = "i";
  infoButton.append(infoIcon);

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "moment-lightbox-close";
  closeButton.setAttribute("aria-label", "Close photo viewer");
  closeButton.dataset.momentLightboxClose = "true";

  const closeIcon = document.createElement("span");
  closeIcon.className = "moment-lightbox-close-icon";
  closeIcon.setAttribute("aria-hidden", "true");
  closeButton.append(closeIcon);

  actions.append(deleteButton, infoButton, closeButton);
  top.append(counter, actions);

  const stage = document.createElement("div");
  stage.className = "moment-lightbox-stage";

  const prevButton = document.createElement("button");
  prevButton.type = "button";
  prevButton.className = "moment-lightbox-nav moment-lightbox-nav--prev";
  prevButton.setAttribute("aria-label", "Previous photo");
  prevButton.dataset.momentLightboxPrev = "true";

  const prevIcon = document.createElement("span");
  prevIcon.className = "moment-lightbox-nav-icon";
  prevIcon.setAttribute("aria-hidden", "true");
  prevButton.append(prevIcon);

  const figure = document.createElement("figure");
  figure.className = "moment-lightbox-figure";

  const image = document.createElement("img");
  image.className = "moment-lightbox-image";
  image.decoding = "async";
  image.alt = "";
  figure.append(image);

  const nextButton = document.createElement("button");
  nextButton.type = "button";
  nextButton.className = "moment-lightbox-nav moment-lightbox-nav--next";
  nextButton.setAttribute("aria-label", "Next photo");
  nextButton.dataset.momentLightboxNext = "true";

  const nextIcon = document.createElement("span");
  nextIcon.className = "moment-lightbox-nav-icon";
  nextIcon.setAttribute("aria-hidden", "true");
  nextButton.append(nextIcon);

  stage.append(prevButton, figure, nextButton);

  const info = document.createElement("div");
  info.className = "moment-lightbox-info";
  info.hidden = true;
  info.dataset.momentLightboxInspector = "true";

  const headerRow = document.createElement("div");
  headerRow.className = "moment-inspector-header";

  const titleWrap = document.createElement("div");
  titleWrap.className = "moment-inspector-title-row";

  const title = document.createElement("h2");
  title.id = "moment-lightbox-title";
  title.className = "moment-lightbox-title";

  const badges = document.createElement("div");
  badges.className = "moment-inspector-badges";
  badges.hidden = true;
  badges.dataset.momentLightboxBadges = "true";

  titleWrap.append(title, badges);

  const caption = document.createElement("p");
  caption.className = "moment-lightbox-caption";
  caption.hidden = true;

  headerRow.append(titleWrap, caption);

  const exifBox = document.createElement("div");
  exifBox.className = "moment-exif-box";
  exifBox.hidden = true;
  exifBox.dataset.momentLightboxExif = "true";

  const deviceRow = document.createElement("div");
  deviceRow.className = "moment-exif-device-row";
  deviceRow.hidden = true;
  deviceRow.dataset.momentExifDeviceRow = "true";

  const deviceStack = document.createElement("div");
  deviceStack.className = "moment-exif-device-stack";

  const deviceName = document.createElement("span");
  deviceName.className = "moment-exif-device";
  deviceName.dataset.momentExifDevice = "true";

  const lensName = document.createElement("span");
  lensName.className = "moment-exif-lens";
  lensName.hidden = true;
  lensName.dataset.momentExifLens = "true";

  deviceStack.append(deviceName, lensName);

  const formatTag = document.createElement("span");
  formatTag.className = "moment-exif-format-pill";
  formatTag.hidden = true;
  formatTag.dataset.momentExifFormat = "true";

  deviceRow.append(deviceStack, formatTag);

  const specsRow = document.createElement("div");
  specsRow.className = "moment-exif-specs-row";
  specsRow.hidden = true;
  specsRow.dataset.momentExifSpecs = "true";

  const exposureRow = document.createElement("div");
  exposureRow.className = "moment-exif-exposure-row";
  exposureRow.hidden = true;
  exposureRow.dataset.momentExifExposure = "true";

  const locationRow = document.createElement("div");
  locationRow.className = "moment-exif-location-row";
  locationRow.hidden = true;
  locationRow.dataset.momentExifLocationRow = "true";

  const locationPrimary = document.createElement("span");
  locationPrimary.className = "moment-exif-location-name";
  locationPrimary.dataset.momentExifLocation = "true";

  const locationCoords = document.createElement("span");
  locationCoords.className = "moment-exif-location-coords";
  locationCoords.hidden = true;
  locationCoords.dataset.momentExifCoords = "true";

  locationRow.append(locationPrimary, locationCoords);

  exifBox.append(deviceRow, specsRow, exposureRow, locationRow);
  info.append(headerRow, exifBox);

  lightbox.append(backdrop, top, stage, info);
  document.body.append(lightbox);

  return lightbox;
}

export function cleanupHomeShellMomentGallery(): void {
  const browserWindow = window as HomeShellMomentWindow;

  browserWindow.__homeShellMomentGalleryCleanup?.();
  browserWindow.__homeShellMomentGalleryCleanup = undefined;

  window.clearTimeout(closeLightboxTimer);
  closeLightboxTimer = 0;
  lastFocusedElement = null;
  document.documentElement.classList.remove("moment-lightbox-open");
  document.getElementById(LIGHTBOX_ID)?.remove();
}

export function initHomeShellMomentGallery(): void {
  cleanupHomeShellMomentGallery();

  const gallery = document.querySelector("[data-moment-gallery]");
  if (!(gallery instanceof HTMLElement)) return;

  const browserWindow = window as HomeShellMomentWindow;
  const controller = new AbortController();
  const { signal } = controller;

  let triggers: HTMLButtonElement[] = [];
  let activeIndex = -1;
  let inspectorVisible = true;
  let touchStartX = 0;
  let touchStartY = 0;
  let hasContentForInspector = false;

  const isLightboxOpen = () => {
    const lightbox = document.getElementById(LIGHTBOX_ID);
    return (
      lightbox instanceof HTMLElement &&
      !lightbox.hidden &&
      lightbox.dataset.lightboxState === "open"
    );
  };

  const resetLightboxZoom = (lightbox: HTMLElement) => {
    delete lightbox.dataset.lightboxZoom;
    delete lightbox.dataset.lightboxZoomAxis;
    const figure = lightbox.querySelector(".moment-lightbox-figure");
    if (figure instanceof HTMLElement) {
      if ("scrollTop" in figure) figure.scrollTop = 0;
      if ("scrollLeft" in figure) figure.scrollLeft = 0;
    }
    const image = lightbox.querySelector(".moment-lightbox-image");
    if (image instanceof HTMLElement) {
      delete image.dataset.zoomable;
    }
  };

  const syncLightboxZoomCapability = (
    lightbox: HTMLElement,
    image: HTMLImageElement,
  ) => {
    const naturalW = Number(image.naturalWidth || 0);
    const naturalH = Number(image.naturalHeight || 0);
    if (naturalW <= 0 || naturalH <= 0) {
      delete image.dataset.zoomable;
      return;
    }

    const ratio = naturalW / naturalH;
    const clientW = Number(image.clientWidth || 0);
    const clientH = Number(image.clientHeight || 0);
    const downscaled =
      (clientW > 0 && naturalW > clientW * 1.22) ||
      (clientH > 0 && naturalH > clientH * 1.22);
    const extremeRatio = ratio < 0.72 || ratio > 2.05;
    const zoomable = downscaled || extremeRatio;

    image.dataset.zoomable = zoomable ? "true" : "false";
    lightbox.dataset.lightboxZoomAxis = ratio > 1.8 ? "wide" : "tall";
    lightbox.style?.setProperty?.("--moment-lb-natural-w", `${naturalW}px`);
    lightbox.style?.setProperty?.("--moment-lb-natural-h", `${naturalH}px`);
  };

  const toggleLightboxZoom = () => {
    const lightbox = document.getElementById(LIGHTBOX_ID);
    if (!(lightbox instanceof HTMLElement)) return;
    const image = lightbox.querySelector(".moment-lightbox-image");
    if (
      !(image instanceof HTMLImageElement) ||
      image.dataset.zoomable !== "true"
    ) {
      return;
    }

    if (lightbox.dataset.lightboxZoom === "actual") {
      lightbox.dataset.lightboxZoom = "fit";
      const figure = lightbox.querySelector(".moment-lightbox-figure");
      if (figure instanceof HTMLElement) {
        if ("scrollTop" in figure) figure.scrollTop = 0;
        if ("scrollLeft" in figure) figure.scrollLeft = 0;
      }
    } else {
      syncLightboxZoomCapability(lightbox, image);
      lightbox.dataset.lightboxZoom = "actual";
    }
  };

  const syncInspectorVisibility = () => {
    const lightbox = document.getElementById(LIGHTBOX_ID);
    if (!(lightbox instanceof HTMLElement)) return;
    const info = lightbox.querySelector("[data-moment-lightbox-inspector]");
    const infoBtn = lightbox.querySelector(
      "[data-moment-lightbox-info-toggle]",
    );
    const showInspector = inspectorVisible && hasContentForInspector;

    if (info instanceof HTMLElement) {
      info.hidden = !showInspector;
    }
    lightbox.dataset.inspectorOpen = showInspector ? "true" : "false";
    if (infoBtn instanceof HTMLButtonElement) {
      infoBtn.hidden = !hasContentForInspector;
      infoBtn.setAttribute("aria-pressed", inspectorVisible ? "true" : "false");
    }
  };

  const renderLightboxItem = (index: number) => {
    const lightbox = document.getElementById(LIGHTBOX_ID);
    if (!(lightbox instanceof HTMLElement) || triggers.length === 0) return;

    const normalizedIndex =
      ((index % triggers.length) + triggers.length) % triggers.length;
    activeIndex = normalizedIndex;
    const trigger = triggers[normalizedIndex];
    const meta = parseTriggerMeta(trigger);

    const image = lightbox.querySelector(".moment-lightbox-image");
    const counterText = lightbox.querySelector(
      "[data-moment-lightbox-counter-text]",
    );
    const topTime = lightbox.querySelector("[data-moment-lightbox-top-time]");
    const star = lightbox.querySelector("[data-moment-lightbox-star]");
    const title = lightbox.querySelector(".moment-lightbox-title");
    const badgesEl = lightbox.querySelector("[data-moment-lightbox-badges]");
    const caption = lightbox.querySelector(".moment-lightbox-caption");
    const exifBox = lightbox.querySelector("[data-moment-lightbox-exif]");
    const deviceRow = lightbox.querySelector("[data-moment-exif-device-row]");
    const deviceEl = lightbox.querySelector("[data-moment-exif-device]");
    const lensEl = lightbox.querySelector("[data-moment-exif-lens]");
    const formatEl = lightbox.querySelector("[data-moment-exif-format]");
    const specsEl = lightbox.querySelector("[data-moment-exif-specs]");
    const exposureEl = lightbox.querySelector("[data-moment-exif-exposure]");
    const locationRow = lightbox.querySelector(
      "[data-moment-exif-location-row]",
    );
    const locationEl = lightbox.querySelector("[data-moment-exif-location]");
    const coordsEl = lightbox.querySelector("[data-moment-exif-coords]");
    const prevButton = lightbox.querySelector("[data-moment-lightbox-prev]");
    const nextButton = lightbox.querySelector("[data-moment-lightbox-next]");
    const deleteBtn = lightbox.querySelector(
      "[data-moment-lightbox-delete='true']",
    );

    if (deleteBtn instanceof HTMLButtonElement) {
      const canDelete =
        gallery.dataset.momentAuthenticated === "true" &&
        Boolean(meta.removable && meta.id);
      deleteBtn.hidden = !canDelete;
      deleteBtn.dataset.entryId = meta.id ?? "";
    }

    resetLightboxZoom(lightbox);

    if (image instanceof HTMLImageElement) {
      const sourceImage = trigger.querySelector("img");
      const nextSrc =
        trigger.dataset.momentFullSrc ||
        sourceImage?.src ||
        sourceImage?.currentSrc ||
        "";
      const previousSrc = image.getAttribute("src");
      if (previousSrc && previousSrc !== nextSrc) {
        image.removeAttribute("src");
      }
      image.src = nextSrc;
      image.alt = sourceImage?.getAttribute("alt") || meta.title || "";
      if (image.complete && Number(image.naturalWidth || 0) > 0) {
        syncLightboxZoomCapability(lightbox, image);
      } else {
        image.addEventListener(
          "load",
          () => {
            if (image.getAttribute("src") === nextSrc) {
              syncLightboxZoomCapability(lightbox, image);
            }
          },
          { once: true, signal },
        );
      }
    }

    if (counterText instanceof HTMLElement) {
      const digits = Math.max(2, String(triggers.length).length);
      counterText.textContent = `${String(normalizedIndex + 1).padStart(digits, "0")} / ${String(triggers.length).padStart(digits, "0")}`;
    }

    const timestampText = meta.timestamp?.trim() || "";
    if (topTime instanceof HTMLElement) {
      topTime.textContent = timestampText ? `· ${timestampText}` : "";
      topTime.hidden = !timestampText;
    }

    if (star instanceof HTMLElement) {
      star.hidden = !meta.featured;
    }

    const titleText = meta.title?.trim() || "";
    const captionText = meta.caption?.trim() || "";
    const badgeLabels = [
      ...(Array.isArray(meta.badges) ? meta.badges : []),
      ...(meta.album?.trim() ? [meta.album.trim()] : []),
    ].filter(Boolean);

    if (title instanceof HTMLElement) {
      title.textContent = titleText;
      title.hidden = !titleText;
    }

    if (badgesEl instanceof HTMLElement) {
      clearElement(badgesEl);
      for (const label of badgeLabels) {
        const pill = document.createElement("span");
        pill.className = "moment-inspector-badge";
        pill.textContent = label;
        badgesEl.append(pill);
      }
      badgesEl.hidden = badgeLabels.length === 0;
    }

    if (caption instanceof HTMLElement) {
      caption.textContent = captionText;
      caption.hidden = !captionText;
    }

    // Apple Photos EXIF Box
    const deviceText = meta.device?.trim() || "";
    const lensText = meta.lens?.trim() || "";
    const formatText = meta.format?.trim() || "";

    if (deviceEl instanceof HTMLElement) {
      deviceEl.textContent = deviceText || lensText;
    }
    if (lensEl instanceof HTMLElement) {
      const secondaryLens = deviceText ? lensText : "";
      lensEl.textContent = secondaryLens;
      lensEl.hidden = !secondaryLens;
    }
    if (formatEl instanceof HTMLElement) {
      formatEl.textContent = formatText;
      formatEl.hidden = !formatText;
    }
    const hasDeviceRow = Boolean(deviceText || lensText || formatText);
    if (deviceRow instanceof HTMLElement) {
      deviceRow.hidden = !hasDeviceRow;
    }

    const imageSpecParts = [
      meta.megapixels,
      meta.dimensions,
      meta.fileSize,
      meta.colorSpace,
      timestampText,
    ]
      .map((part) => part?.trim() || "")
      .filter(Boolean);
    const hasSpecsRow = imageSpecParts.length > 0;
    if (specsEl instanceof HTMLElement) {
      specsEl.textContent = imageSpecParts.join(" · ");
      specsEl.hidden = !hasSpecsRow;
    }

    const exposureParts = [
      meta.iso,
      meta.focalLength,
      meta.ev,
      meta.aperture,
      meta.shutter,
    ]
      .map((part) => part?.trim() || "")
      .filter(Boolean);
    const hasExposureRow = exposureParts.length > 0;
    if (exposureEl instanceof HTMLElement) {
      clearElement(exposureEl);
      for (const item of exposureParts) {
        const cell = document.createElement("span");
        cell.className = "moment-exif-exposure-cell";
        cell.textContent = item;
        exposureEl.append(cell);
      }
      exposureEl.hidden = !hasExposureRow;
    }

    const locationText = meta.location?.trim() || "";
    const coordParts = [meta.coordinates?.trim(), meta.altitude?.trim()].filter(
      (part): part is string => Boolean(part),
    );
    const coordSummary = coordParts.join(" · ");
    const hasLocationRow = Boolean(locationText || coordSummary);

    if (locationEl instanceof HTMLElement) {
      locationEl.textContent = locationText || coordSummary;
    }
    if (coordsEl instanceof HTMLElement) {
      const secondaryCoords = locationText ? coordSummary : "";
      coordsEl.textContent = secondaryCoords;
      coordsEl.hidden = !secondaryCoords;
    }
    if (locationRow instanceof HTMLElement) {
      locationRow.hidden = !hasLocationRow;
    }

    const hasExifBox =
      hasDeviceRow || hasSpecsRow || hasExposureRow || hasLocationRow;
    if (exifBox instanceof HTMLElement) {
      exifBox.hidden = !hasExifBox;
    }

    hasContentForInspector =
      Boolean(titleText || captionText || badgeLabels.length > 0) || hasExifBox;
    syncInspectorVisibility();

    const disableNavigation = triggers.length <= 1;
    if (prevButton instanceof HTMLButtonElement) {
      prevButton.disabled = disableNavigation;
    }
    if (nextButton instanceof HTMLButtonElement) {
      nextButton.disabled = disableNavigation;
    }
  };

  const closeLightbox = () => {
    const lightbox = document.getElementById(LIGHTBOX_ID);
    if (!isLightboxOpen() || !(lightbox instanceof HTMLElement)) return;

    window.clearTimeout(closeLightboxTimer);
    closeLightboxTimer = 0;
    document.documentElement.classList.remove("moment-lightbox-open");

    const finishClose = () => {
      closeLightboxTimer = 0;
      resetLightboxZoom(lightbox);
      lightbox.hidden = true;
      lightbox.dataset.lightboxState = "closed";
      lastFocusedElement?.focus({ preventScroll: true });
      lastFocusedElement = null;
      triggers = [];
      activeIndex = -1;
    };

    if (prefersReducedMotion()) {
      finishClose();
      return;
    }

    lightbox.dataset.lightboxState = "closing";
    closeLightboxTimer = window.setTimeout(finishClose, 180);
  };

  const openLightbox = (trigger: HTMLButtonElement) => {
    const lightbox = createLightbox();
    triggers = Array.from(
      gallery.querySelectorAll<HTMLButtonElement>("[data-moment-open]"),
    )
      .map((btn, domIndex) => ({
        btn,
        order: readOrderIndex(btn, domIndex),
        domIndex,
      }))
      .sort((a, b) => a.order - b.order || a.domIndex - b.domIndex)
      .map((entry) => entry.btn);
    const initialIndex = triggers.indexOf(trigger);
    if (initialIndex < 0) return;

    window.clearTimeout(closeLightboxTimer);
    closeLightboxTimer = 0;

    const activeElement = document.activeElement;
    if (
      activeElement instanceof HTMLElement &&
      activeElement.closest(`#${LIGHTBOX_ID}`) !== lightbox
    ) {
      lastFocusedElement = activeElement;
    } else if (!lastFocusedElement) {
      lastFocusedElement = trigger;
    }

    renderLightboxItem(initialIndex);

    lightbox.hidden = false;
    lightbox.dataset.lightboxState = "open";
    document.documentElement.classList.add("moment-lightbox-open");

    const closeButton = lightbox.querySelector(".moment-lightbox-close");
    if (closeButton instanceof HTMLButtonElement) {
      closeButton.focus({ preventScroll: true });
    }
  };

  const stepLightbox = (delta: number) => {
    if (!isLightboxOpen() || triggers.length <= 1) return;
    renderLightboxItem(activeIndex + delta);
  };

  const toggleInspector = () => {
    if (!isLightboxOpen() || !hasContentForInspector) return;
    inspectorVisible = !inspectorVisible;
    syncInspectorVisibility();
  };

  const autoRatioCards = Array.from(
    gallery.querySelectorAll<HTMLElement>("[data-moment-auto-ratio='true']"),
  );
  for (const card of autoRatioCards) {
    const img = card.querySelector("img");
    if (!(img instanceof HTMLImageElement)) continue;
    if (img.complete && Number(img.naturalWidth || 0) > 0) {
      hydrateAutoRatioCard(card, img);
    } else {
      img.addEventListener("load", () => hydrateAutoRatioCard(card, img), {
        once: true,
        signal,
      });
    }
  }

  gallery.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const openButton = target.closest("[data-moment-open]");
      if (openButton instanceof HTMLButtonElement) {
        openLightbox(openButton);
      }
    },
    { signal },
  );

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      if (target.closest("[data-moment-lightbox-close='true']")) {
        closeLightbox();
        return;
      }

      if (target.closest("[data-moment-lightbox-info-toggle='true']")) {
        toggleInspector();
        return;
      }

      const deleteBtn = target.closest("[data-moment-lightbox-delete='true']");
      if (deleteBtn instanceof HTMLButtonElement) {
        const entryId = deleteBtn.dataset.entryId || "";
        const csrfToken = gallery.dataset.momentCsrf || "";
        if (!entryId || !csrfToken) return;
        if (
          typeof window.confirm === "function" &&
          !window.confirm("Delete this uploaded photo permanently?")
        ) {
          return;
        }
        deleteBtn.disabled = true;
        void fetch("/api/moment/entries", {
          method: "DELETE",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Moment-CSRF": csrfToken,
          },
          body: JSON.stringify({ id: entryId }),
        }).then((res) => {
          if (res.ok) {
            closeLightbox();
            window.location.assign("/moment/");
          } else {
            deleteBtn.disabled = false;
          }
        });
        return;
      }

      if (target.closest("[data-moment-lightbox-prev='true']")) {
        stepLightbox(-1);
        return;
      }

      if (target.closest("[data-moment-lightbox-next='true']")) {
        stepLightbox(1);
        return;
      }

      if (target.closest(".moment-lightbox-image")) {
        toggleLightboxZoom();
      }
    },
    { signal },
  );

  document.addEventListener(
    "keydown",
    (event) => {
      if (!isLightboxOpen()) return;

      if (event.key === "Escape") {
        event.preventDefault();
        closeLightbox();
        return;
      }

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepLightbox(-1);
        return;
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        stepLightbox(1);
        return;
      }

      if (
        (event.key === "i" || event.key === "I") &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        toggleInspector();
        return;
      }

      if (event.key === "Tab") {
        const lightbox = document.getElementById(LIGHTBOX_ID);
        if (!(lightbox instanceof HTMLElement)) return;

        const focusable = Array.from(
          lightbox.querySelectorAll<HTMLButtonElement>(
            "button:not(.moment-lightbox-backdrop):not(:disabled)",
          ),
        ).filter((btn) => !btn.hidden);
        if (focusable.length === 0) return;

        const currentIndex = focusable.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const nextFocusIndex = event.shiftKey
          ? currentIndex <= 0
            ? focusable.length - 1
            : currentIndex - 1
          : currentIndex === -1 || currentIndex >= focusable.length - 1
            ? 0
            : currentIndex + 1;

        event.preventDefault();
        focusable[nextFocusIndex].focus({ preventScroll: true });
      }
    },
    { signal },
  );

  document.addEventListener(
    "touchstart",
    (event) => {
      if (!isLightboxOpen() || event.touches.length !== 1) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(`#${LIGHTBOX_ID}`)) {
        return;
      }
      touchStartX = event.touches[0].clientX;
      touchStartY = event.touches[0].clientY;
    },
    { passive: true, signal },
  );

  document.addEventListener(
    "touchend",
    (event) => {
      if (!isLightboxOpen() || event.changedTouches.length !== 1) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(`#${LIGHTBOX_ID}`)) {
        return;
      }
      const lightbox = document.getElementById(LIGHTBOX_ID);
      if (
        lightbox instanceof HTMLElement &&
        lightbox.dataset.lightboxZoom === "actual"
      ) {
        return;
      }
      const deltaX = event.changedTouches[0].clientX - touchStartX;
      const deltaY = event.changedTouches[0].clientY - touchStartY;

      if (Math.abs(deltaX) > 48 && Math.abs(deltaX) > Math.abs(deltaY) * 1.2) {
        stepLightbox(deltaX > 0 ? -1 : 1);
      }
    },
    { passive: true, signal },
  );

  let studioCleanup: (() => void) | null = null;
  let studioBootPromise: Promise<{ open: () => Promise<void> } | null> | null =
    null;

  const ensureStudioLoaded = () => {
    if (studioBootPromise) return studioBootPromise;
    studioBootPromise = import("./home-shell-moment-studio").then(
      ({ MomentStudioController }) => {
        if (signal.aborted) return null;
        const studio = new MomentStudioController();
        studio.mount(gallery);
        studioCleanup = () => studio.destroy();
        return studio;
      },
    );
    return studioBootPromise;
  };

  const isStudioHashActive = () => {
    const hash =
      typeof window.location?.hash === "string"
        ? window.location.hash.trim().toLowerCase()
        : "";
    return hash === "#upload" || hash === "#studio";
  };

  gallery.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("[data-moment-studio-open]")) {
        void ensureStudioLoaded().then((studio) => {
          if (signal.aborted) return;
          void studio?.open();
        });
      }
    },
    { signal },
  );

  if (gallery.dataset.momentAuthenticated === "true" || isStudioHashActive()) {
    void ensureStudioLoaded();
  }

  window.addEventListener(
    "hashchange",
    () => {
      if (isStudioHashActive()) {
        void ensureStudioLoaded();
      }
    },
    { signal },
  );

  browserWindow.__homeShellMomentGalleryCleanup = () => {
    controller.abort();
    studioCleanup?.();
    studioCleanup = null;
    window.clearTimeout(closeLightboxTimer);
    closeLightboxTimer = 0;
    lastFocusedElement = null;
    triggers = [];
    activeIndex = -1;
    document.documentElement.classList.remove("moment-lightbox-open");
    document.getElementById(LIGHTBOX_ID)?.remove();
  };
}
