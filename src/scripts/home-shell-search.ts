import {
  algoliaSiteSearchConfig,
  isAlgoliaSiteSearchConfigured,
} from "../config/search";
import type { AlgoliaSiteSearchConfig } from "../config/search";

type SiteSearchGlobal = {
  init: (config: AlgoliaSiteSearchConfig & { container: string }) => void;
  destroy?: (container: string) => void;
};

type SearchWindow = Window & {
  SiteSearch?: SiteSearchGlobal;
  __homeShellSearchKeyboardBound?: boolean;
  __homeShellSiteSearchScript?: Promise<void>;
};

const SITESEARCH_CONTAINER_SELECTOR = "#home-shell-search";
const SITESEARCH_VERSION = "1.0.14";
const SITESEARCH_CSS_URLS = [
  `https://unpkg.com/@algolia/sitesearch@${SITESEARCH_VERSION}/dist/search.min.css`,
  `https://cdn.jsdelivr.net/npm/@algolia/sitesearch@${SITESEARCH_VERSION}/dist/search.min.css`,
] as const;
const SITESEARCH_SCRIPT_URLS = [
  `https://unpkg.com/@algolia/sitesearch@${SITESEARCH_VERSION}/dist/search.min.js`,
  `https://cdn.jsdelivr.net/npm/@algolia/sitesearch@${SITESEARCH_VERSION}/dist/search.min.js`,
] as const;
const SITESEARCH_CSS_INTEGRITY =
  "sha384-pgofof6ATMTFXVWpwfLahj0fqttJy7NtY3okMfmFloOmzpaIIpSoPNfOAy5Us2DK";
const SITESEARCH_SCRIPT_INTEGRITY =
  "sha384-CYDMH2LTcf/m9fSqjNZYOqfPq5CSCecUGBH/r+r3AZRjKkF3zx0+33hyT5BCl7ZV";
const WAIT_FOR_BUTTON_ATTEMPTS = 30;

let activeSearchConfig: AlgoliaSiteSearchConfig = algoliaSiteSearchConfig;
let openGeneration = 0;
let pendingOpen: Promise<void> | undefined;
let pendingContainer: HTMLElement | undefined;

function isSearchConfigured(config: AlgoliaSiteSearchConfig) {
  return config === algoliaSiteSearchConfig
    ? isAlgoliaSiteSearchConfigured
    : Boolean(config.applicationId && config.apiKey && config.indexName);
}

function getCurrentDarkMode(
  config: AlgoliaSiteSearchConfig = activeSearchConfig,
) {
  const theme = document.documentElement.dataset.theme;

  if (theme === "dark") return true;
  if (theme === "light") return false;

  return config.darkMode;
}

function getSearchContainer() {
  return (
    document.querySelector<HTMLElement>(SITESEARCH_CONTAINER_SELECTOR) ??
    document.querySelector<HTMLElement>("[data-home-shell-search-container]")
  );
}

function appendSiteSearchStylesheet(urlIndex = 0) {
  const url = SITESEARCH_CSS_URLS[urlIndex];
  if (!url) return;

  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  link.integrity = SITESEARCH_CSS_INTEGRITY;
  link.crossOrigin = "anonymous";
  link.setAttribute("data-home-shell-sitesearch-style", "true");
  link.setAttribute(
    "data-astro-transition-persist",
    "home-shell-sitesearch-style",
  );
  link.addEventListener(
    "error",
    () => {
      link.remove();
      if (urlIndex + 1 < SITESEARCH_CSS_URLS.length) {
        appendSiteSearchStylesheet(urlIndex + 1);
      }
    },
    { once: true },
  );
  document.head.append(link);
}

function loadSiteSearchStyles() {
  if (document.querySelector("[data-home-shell-sitesearch-style]")) return;
  appendSiteSearchStylesheet(0);
}

function loadScriptFromUrl(url: string) {
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.async = true;
    script.integrity = SITESEARCH_SCRIPT_INTEGRITY;
    script.crossOrigin = "anonymous";
    script.setAttribute("data-home-shell-sitesearch-script", "true");

    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener(
      "error",
      () => {
        // Drop the dead tag so the fallback mirror or next attempt can retry cleanly.
        script.remove();
        reject(new Error(`Failed to load Algolia SiteSearch from ${url}.`));
      },
      { once: true },
    );

    document.head.append(script);
  });
}

function loadSiteSearchScript(browserWindow: SearchWindow) {
  if (browserWindow.SiteSearch) return Promise.resolve();
  if (browserWindow.__homeShellSiteSearchScript)
    return browserWindow.__homeShellSiteSearchScript;

  const scriptPromise = (async () => {
    let lastError: unknown;

    for (const url of SITESEARCH_SCRIPT_URLS) {
      try {
        await loadScriptFromUrl(url);
        return;
      } catch (error) {
        lastError = error;
      }
    }

    throw lastError ?? new Error("Failed to load Algolia SiteSearch.");
  })();

  browserWindow.__homeShellSiteSearchScript = scriptPromise;
  scriptPromise
    .catch(() => {})
    .finally(() => {
      if (
        browserWindow.__homeShellSiteSearchScript === scriptPromise &&
        !browserWindow.SiteSearch
      ) {
        browserWindow.__homeShellSiteSearchScript = undefined;
      }
    });

  return scriptPromise;
}

function initializeSiteSearch(
  container: HTMLElement,
  browserWindow: SearchWindow,
  config: AlgoliaSiteSearchConfig,
) {
  loadSiteSearchStyles();

  const darkMode = getCurrentDarkMode(config);
  const theme = darkMode ? "dark" : "light";

  if (
    container.dataset.searchInitialized === "true" &&
    container.dataset.searchTheme === theme
  )
    return;

  if (!browserWindow.SiteSearch)
    throw new Error("Algolia SiteSearch is not available.");

  container.removeAttribute("aria-hidden");
  browserWindow.SiteSearch.destroy?.(SITESEARCH_CONTAINER_SELECTOR);
  browserWindow.SiteSearch.init({
    ...config,
    container: SITESEARCH_CONTAINER_SELECTOR,
    darkMode,
  });

  container.dataset.searchInitialized = "true";
  container.dataset.searchTheme = theme;
}

function waitForSiteSearchButton(container: HTMLElement) {
  return new Promise<HTMLButtonElement | null>((resolve, reject) => {
    let attempts = 0;

    const check = () => {
      if (!container.isConnected) {
        resolve(null);
        return;
      }

      const button =
        container.querySelector<HTMLButtonElement>(".sitesearch-button");

      if (button) {
        button.tabIndex = -1;
        resolve(button);
        return;
      }

      attempts += 1;
      if (attempts >= WAIT_FOR_BUTTON_ATTEMPTS) {
        reject(new Error("Algolia SiteSearch button was not rendered."));
        return;
      }

      window.requestAnimationFrame(check);
    };

    check();
  });
}

function openSiteSearch(
  container: HTMLElement,
  trigger: HTMLButtonElement,
  config: AlgoliaSiteSearchConfig,
) {
  if (pendingOpen && pendingContainer === container && container.isConnected) {
    return pendingOpen;
  }

  const generation = ++openGeneration;
  pendingContainer = container;

  const currentOpen = (async () => {
    const browserWindow = window as SearchWindow;

    trigger.disabled = true;
    loadSiteSearchStyles();
    await loadSiteSearchScript(browserWindow);
    if (!container.isConnected || generation !== openGeneration) return;

    initializeSiteSearch(container, browserWindow, config);

    const button = await waitForSiteSearchButton(container);
    if (!button || !container.isConnected || generation !== openGeneration) {
      return;
    }

    button.click();
  })()
    .catch((error) => {
      console.error(error);
    })
    .finally(() => {
      trigger.disabled = false;
      if (pendingOpen === currentOpen) {
        pendingOpen = undefined;
        pendingContainer = undefined;
      }
    });

  pendingOpen = currentOpen;
  return currentOpen;
}

export function cleanupHomeShellSearch() {
  openGeneration += 1;
  pendingOpen = undefined;
  pendingContainer = undefined;

  const browserWindow = window as SearchWindow;
  browserWindow.SiteSearch?.destroy?.(SITESEARCH_CONTAINER_SELECTOR);

  const container = getSearchContainer();
  if (container) {
    delete container.dataset.searchInitialized;
    delete container.dataset.searchTheme;
  }
}

export function initHomeShellSearch(
  config: AlgoliaSiteSearchConfig = algoliaSiteSearchConfig,
) {
  if (!isSearchConfigured(config)) return;

  activeSearchConfig = config;
  const browserWindow = window as SearchWindow;
  const trigger = document.querySelector<HTMLButtonElement>(
    "[data-home-shell-search-trigger]",
  );
  const container = getSearchContainer();

  if (!trigger || !container) return;

  if (trigger.dataset.searchInitialized !== "true") {
    trigger.addEventListener("click", () => {
      void openSiteSearch(container, trigger, activeSearchConfig);
    });
    trigger.dataset.searchInitialized = "true";
  }

  if (!browserWindow.__homeShellSearchKeyboardBound) {
    document.addEventListener("keydown", (event) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.key?.toLowerCase() !== "k"
      ) {
        return;
      }

      const currentTrigger = document.querySelector<HTMLButtonElement>(
        "[data-home-shell-search-trigger]",
      );
      const currentContainer = getSearchContainer();

      if (!currentTrigger || !currentContainer) return;

      const expectedTheme = getCurrentDarkMode(activeSearchConfig)
        ? "dark"
        : "light";
      if (
        currentContainer.dataset.searchInitialized === "true" &&
        currentContainer.dataset.searchTheme === expectedTheme
      ) {
        return;
      }

      if (currentContainer.dataset.searchInitialized === "true") {
        cleanupHomeShellSearch();
      }

      event.preventDefault();
      void openSiteSearch(currentContainer, currentTrigger, activeSearchConfig);
    });

    browserWindow.__homeShellSearchKeyboardBound = true;
  }
}
