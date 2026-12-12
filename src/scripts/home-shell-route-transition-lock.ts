type RouteTransitionWindow = Window & {
  __homeShellRouteTransitionLockBound?: boolean;
  __homeShellRouteTransitionUnlockTimer?: number;
  __homeShellRouteTransitionSwapTimer?: number;
};

type TransitionEventWithSignal = Event & {
  signal?: AbortSignal;
};

type TransitionEventWithViewTransition = Event & {
  newDocument?: Document;
  viewTransition?: {
    finished?: Promise<unknown>;
    updateCallbackDone?: Promise<unknown>;
  };
};

const ROUTE_TRANSITION_UNLOCK_TIMEOUT_MS = 900;
const PANEL_TRANSITION_SCROLL_THRESHOLD_PX = 320;
const LINKS_ROUTE_PATHNAME = "/links/";

function normalizePathname(pathname: string) {
  return pathname.endsWith("/") ? pathname : `${pathname}/`;
}

export function initHomeShellRouteTransitionLock() {
  const browserWindow = window as RouteTransitionWindow;

  if (browserWindow.__homeShellRouteTransitionLockBound) return;

  const clearUnlockTimer = () => {
    window.clearTimeout(browserWindow.__homeShellRouteTransitionUnlockTimer);
    browserWindow.__homeShellRouteTransitionUnlockTimer = undefined;
  };

  const clearSwapTimer = () => {
    window.clearTimeout(browserWindow.__homeShellRouteTransitionSwapTimer);
    browserWindow.__homeShellRouteTransitionSwapTimer = undefined;
  };

  const unlockRouteTransition = () => {
    clearUnlockTimer();
    clearSwapTimer();
    delete document.documentElement.dataset.routeTransitioning;
    delete document.documentElement.dataset.routeSwapping;
    delete document.documentElement.dataset.disablePanelTransition;
  };

  const lockRouteTransition = () => {
    clearUnlockTimer();
    document.documentElement.dataset.routeTransitioning = "true";
    browserWindow.__homeShellRouteTransitionUnlockTimer = window.setTimeout(
      unlockRouteTransition,
      ROUTE_TRANSITION_UNLOCK_TIMEOUT_MS,
    );
  };

  const isLinksRoute = (url: URL) =>
    normalizePathname(url.pathname) === LINKS_ROUTE_PATHNAME;

  const updatePanelTransitionState = (
    targetLink?: HTMLAnchorElement | HTMLAreaElement | null,
  ) => {
    let targetUrl: URL | undefined;
    if (targetLink) {
      try {
        targetUrl = new URL(targetLink.href, window.location.href);
      } catch {
        targetUrl = undefined;
      }
    }

    let currentUrl: URL | undefined;
    try {
      currentUrl = new URL(window.location.href);
    } catch {
      currentUrl = undefined;
    }

    if (
      window.scrollY > PANEL_TRANSITION_SCROLL_THRESHOLD_PX ||
      (currentUrl && isLinksRoute(currentUrl)) ||
      (targetUrl && isLinksRoute(targetUrl))
    ) {
      document.documentElement.dataset.disablePanelTransition = "true";
    } else {
      delete document.documentElement.dataset.disablePanelTransition;
    }
  };

  const isModifiedClick = (event: MouseEvent) =>
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey;

  const getRoutedLink = (event: MouseEvent) => {
    const target = event.composedPath()[0];
    if (!(target instanceof Element)) return null;

    const link = target.closest("a, area");
    if (
      !(link instanceof HTMLAnchorElement) &&
      !(link instanceof HTMLAreaElement)
    )
      return null;
    if (
      !link.href ||
      link.hasAttribute("download") ||
      link.dataset.astroReload !== undefined
    )
      return null;

    const linkTarget = link instanceof HTMLElement ? link.target : "";
    if (linkTarget && linkTarget !== "_self") return null;

    let url: URL;
    try {
      url = new URL(link.href, window.location.href);
    } catch {
      return null;
    }
    if (url.origin !== window.location.origin) return null;
    if (
      url.pathname === window.location.pathname &&
      url.search === window.location.search &&
      url.hash
    )
      return null;

    return link;
  };

  document.addEventListener(
    "click",
    (event) => {
      const routedLink = getRoutedLink(event);
      if (event.defaultPrevented || isModifiedClick(event) || !routedLink)
        return;

      if (document.documentElement.dataset.routeTransitioning === "true") {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      updatePanelTransitionState(routedLink);
      lockRouteTransition();
    },
    { capture: true },
  );

  document.addEventListener("astro:before-preparation", (event) => {
    updatePanelTransitionState();
    lockRouteTransition();

    const signal = (event as TransitionEventWithSignal).signal;
    signal?.addEventListener("abort", unlockRouteTransition, { once: true });
  });

  document.addEventListener("astro:before-swap", (event) => {
    const transitionEvent = event as TransitionEventWithViewTransition;
    transitionEvent.newDocument?.documentElement.setAttribute(
      "data-route-transitioning",
      "true",
    );
    transitionEvent.newDocument?.documentElement.setAttribute(
      "data-route-swapping",
      "true",
    );

    if (transitionEvent.newDocument?.querySelector(".content-page--links")) {
      transitionEvent.newDocument.documentElement.setAttribute(
        "data-disable-panel-transition",
        "true",
      );
    }

    clearSwapTimer();
    browserWindow.__homeShellRouteTransitionSwapTimer = window.setTimeout(
      () => {
        delete document.documentElement.dataset.routeSwapping;
        browserWindow.__homeShellRouteTransitionSwapTimer = undefined;
      },
      1200,
    );

    const transitionDone =
      transitionEvent.viewTransition?.finished ??
      transitionEvent.viewTransition?.updateCallbackDone;

    void transitionDone
      ?.finally(unlockRouteTransition)
      .catch(unlockRouteTransition);

    if (!transitionDone) {
      window.setTimeout(unlockRouteTransition, 0);
    }
  });

  window.addEventListener("pageshow", unlockRouteTransition);
  browserWindow.__homeShellRouteTransitionLockBound = true;
}
