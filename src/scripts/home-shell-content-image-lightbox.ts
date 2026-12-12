type HomeShellImageLightboxWindow = Window & {
  __homeShellImageLightboxBound?: boolean;
  __homeShellImageLightboxCleanup?: () => void;
};

const LIGHTBOX_ID = "content-image-lightbox";
let lastFocusedElement: HTMLElement | null = null;
let closeLightboxTimer = 0;

function getImageCaption(image: HTMLImageElement) {
  const figure = image.closest(".content-image-figure");
  const caption = figure?.querySelector(".content-image-caption");

  return caption?.textContent?.trim() || image.alt.trim();
}

function createLightbox() {
  const existingLightbox = document.getElementById(LIGHTBOX_ID);
  if (existingLightbox instanceof HTMLElement) return existingLightbox;

  const lightbox = document.createElement("div");
  lightbox.id = LIGHTBOX_ID;
  lightbox.className = "content-image-lightbox";
  lightbox.hidden = true;
  lightbox.setAttribute("role", "dialog");
  lightbox.setAttribute("aria-modal", "true");
  lightbox.setAttribute("aria-label", "Image preview");

  const backdrop = document.createElement("button");
  backdrop.className = "content-image-lightbox-backdrop";
  backdrop.type = "button";
  backdrop.setAttribute("aria-label", "Close image preview");
  backdrop.dataset.contentImageLightboxClose = "true";

  const frame = document.createElement("figure");
  frame.className = "content-image-lightbox-frame";

  const closeButton = document.createElement("button");
  closeButton.className = "content-image-lightbox-close";
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close image preview");
  closeButton.dataset.iconTooltip = "";
  closeButton.dataset.tooltipPlacement = "bottom";
  closeButton.dataset.tooltipAlign = "end";
  closeButton.dataset.contentImageLightboxClose = "true";

  const closeIcon = document.createElement("span");
  closeIcon.setAttribute("aria-hidden", "true");
  closeButton.append(closeIcon);

  const image = document.createElement("img");
  image.className = "content-image-lightbox-image";
  image.decoding = "async";
  image.alt = "";

  const caption = document.createElement("figcaption");
  caption.className = "content-image-lightbox-caption";
  caption.hidden = true;

  frame.append(closeButton, image, caption);
  lightbox.append(backdrop, frame);
  document.body.append(lightbox);

  return lightbox;
}

function getLightboxImage(lightbox: HTMLElement) {
  return lightbox.querySelector(".content-image-lightbox-image");
}

function getLightboxCaption(lightbox: HTMLElement) {
  return lightbox.querySelector(".content-image-lightbox-caption");
}

function getLightboxCloseButton(lightbox: HTMLElement) {
  return lightbox.querySelector(".content-image-lightbox-close");
}

function isLightboxOpen(lightbox: HTMLElement | null): lightbox is HTMLElement {
  return (
    lightbox instanceof HTMLElement &&
    !lightbox.hidden &&
    lightbox.dataset.lightboxState === "open"
  );
}

function finishClosingLightbox(lightbox: HTMLElement) {
  closeLightboxTimer = 0;
  lightbox.hidden = true;
  lightbox.dataset.lightboxState = "closed";
  lastFocusedElement?.focus({ preventScroll: true });
  lastFocusedElement = null;
}

function prefersReducedMotion() {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function closeLightbox() {
  const lightbox = document.getElementById(LIGHTBOX_ID);
  if (!isLightboxOpen(lightbox)) return;

  window.clearTimeout(closeLightboxTimer);
  closeLightboxTimer = 0;
  document.documentElement.classList.remove("content-image-lightbox-open");

  if (prefersReducedMotion()) {
    finishClosingLightbox(lightbox);
    return;
  }

  lightbox.dataset.lightboxState = "closing";
  closeLightboxTimer = window.setTimeout(() => {
    finishClosingLightbox(lightbox);
  }, 180);
}

function openLightbox(sourceImage: HTMLImageElement) {
  const lightbox = createLightbox();
  const image = getLightboxImage(lightbox);
  const caption = getLightboxCaption(lightbox);
  const closeButton = getLightboxCloseButton(lightbox);
  const captionText = getImageCaption(sourceImage);

  if (!(image instanceof HTMLImageElement)) return;

  window.clearTimeout(closeLightboxTimer);
  closeLightboxTimer = 0;

  const activeElement = document.activeElement;
  if (
    activeElement instanceof HTMLElement &&
    activeElement.closest(`#${LIGHTBOX_ID}`) !== lightbox
  ) {
    lastFocusedElement = activeElement;
  } else if (!(activeElement instanceof HTMLElement)) {
    lastFocusedElement = null;
  }

  // `src` holds the full-size variant while `currentSrc` is whatever narrow
  // srcset candidate the browser picked for the article column — opening that
  // one full-screen would show a blown-up thumbnail.
  const nextSrc = sourceImage.src || sourceImage.currentSrc;
  if (image.getAttribute("src") !== nextSrc) {
    image.removeAttribute("src");
  }
  image.src = nextSrc;
  image.alt = sourceImage.alt;

  if (caption instanceof HTMLElement) {
    caption.textContent = captionText;
    caption.hidden = !captionText;
  }

  lightbox.hidden = false;
  lightbox.dataset.lightboxState = "open";
  document.documentElement.classList.add("content-image-lightbox-open");

  if (closeButton instanceof HTMLButtonElement) {
    closeButton.focus({ preventScroll: true });
  }
}

function getClickedContentImage(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;

  const image = target.closest(".content-image-figure img");
  if (!(image instanceof HTMLImageElement) || image.closest("a")) return null;

  return image;
}

export function cleanupHomeShellContentImageLightbox() {
  const browserWindow = window as HomeShellImageLightboxWindow;

  browserWindow.__homeShellImageLightboxCleanup?.();
  browserWindow.__homeShellImageLightboxCleanup = undefined;
  browserWindow.__homeShellImageLightboxBound = undefined;

  window.clearTimeout(closeLightboxTimer);
  closeLightboxTimer = 0;
  lastFocusedElement = null;
  document.documentElement.classList.remove("content-image-lightbox-open");
  document.getElementById(LIGHTBOX_ID)?.remove();
}

export function initHomeShellContentImageLightbox() {
  if (!document.querySelector(".content-image-figure img")) return;

  const browserWindow = window as HomeShellImageLightboxWindow;
  if (browserWindow.__homeShellImageLightboxBound) return;

  browserWindow.__homeShellImageLightboxBound = true;
  const controller = new AbortController();
  browserWindow.__homeShellImageLightboxCleanup = () => {
    controller.abort();
  };

  document.addEventListener(
    "click",
    (event) => {
      const closeTarget =
        event.target instanceof Element
          ? event.target.closest("[data-content-image-lightbox-close='true']")
          : null;

      if (closeTarget) {
        closeLightbox();
        return;
      }

      const image = getClickedContentImage(event.target);
      if (!image) return;

      event.preventDefault();
      openLightbox(image);
    },
    { signal: controller.signal },
  );

  document.addEventListener(
    "keydown",
    (event) => {
      const lightbox = document.getElementById(LIGHTBOX_ID);
      const image = getClickedContentImage(event.target);

      if (
        image &&
        (event.key === "Enter" || event.key === " ") &&
        !isLightboxOpen(lightbox)
      ) {
        event.preventDefault();
        openLightbox(image);
        return;
      }

      if (!isLightboxOpen(lightbox)) return;

      if (event.key === "Escape") {
        closeLightbox();
        return;
      }

      if (event.key === "Tab") {
        const closeButton = getLightboxCloseButton(lightbox);

        if (closeButton instanceof HTMLButtonElement) {
          event.preventDefault();
          closeButton.focus({ preventScroll: true });
        }
      }
    },
    { signal: controller.signal },
  );
}
