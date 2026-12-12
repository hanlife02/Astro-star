type FriendFeedWindow = Window & {
  __homeShellFriendFeedCleanup?: () => void;
};

interface HydratedFriendFeedEntry {
  authorName: string;
  title: string;
  href: string;
  publishedAtIso: string | null;
  publishedLabel: string | null;
}

const ROOT_SELECTOR = "[data-friend-feed='true']";
const LIST_SELECTOR = "[data-friend-feed-list='true']";
const ITEM_SELECTOR = "[data-friend-feed-item='true']";
const ACTIONS_SELECTOR = "[data-friend-feed-actions='true']";
const EMPTY_SELECTOR = "[data-friend-feed-empty='true']";
const MORE_SELECTOR = "[data-friend-feed-more='true']";
const LESS_SELECTOR = "[data-friend-feed-less='true']";
const LINK_SELECTOR = ".friend-feed-link";
const DEFAULT_ENDPOINT = "/api/friend-feed.json";

function toPositiveInteger(value: string | undefined, fallback: number) {
  const parsedValue = Number.parseInt(value ?? "", 10);

  return Number.isFinite(parsedValue) && parsedValue > 0
    ? parsedValue
    : fallback;
}

function sanitizeHttpHref(input: string | null | undefined) {
  const value = input?.trim();
  if (!value) return null;

  try {
    const url = new URL(value, window.location.origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function syncFriendFeedList(list: HTMLElement) {
  const items = Array.from(list.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
  const initialCount = toPositiveInteger(
    list.dataset.friendFeedInitialCount,
    5,
  );
  const requestedCount = Math.max(
    initialCount,
    toPositiveInteger(list.dataset.friendFeedVisibleCount, initialCount),
  );
  const visibleCount = Math.min(items.length, requestedCount);
  const root = list.closest<HTMLElement>(ROOT_SELECTOR);
  const actions = root?.querySelector<HTMLElement>(ACTIONS_SELECTOR);
  const empty = root?.querySelector<HTMLElement>(EMPTY_SELECTOR);
  const moreButton = root?.querySelector<HTMLButtonElement>(MORE_SELECTOR);
  const lessButton = root?.querySelector<HTMLButtonElement>(LESS_SELECTOR);

  list.dataset.friendFeedVisibleCount = String(
    items.length < initialCount ? initialCount : visibleCount,
  );
  list.hidden = items.length === 0;
  if (empty) {
    empty.hidden = items.length > 0;
  }

  items.forEach((item, index) => {
    const link = item.querySelector<HTMLAnchorElement>(LINK_SELECTOR);

    if (index < visibleCount) {
      delete item.dataset.friendFeedHidden;
      item.removeAttribute("aria-hidden");
      link?.removeAttribute("tabindex");
    } else {
      item.dataset.friendFeedHidden = "true";
      item.setAttribute("aria-hidden", "true");
      link?.setAttribute("tabindex", "-1");
    }
  });

  const showMore = visibleCount < items.length;
  const showLess = visibleCount > initialCount;

  if (moreButton) {
    moreButton.hidden = !showMore;
  }

  if (lessButton) {
    lessButton.hidden = !showLess;
  }

  if (actions) {
    actions.hidden = !showMore && !showLess;
  }
}

function createFriendFeedListItem(entry: HydratedFriendFeedEntry) {
  const item = document.createElement("li");
  item.className = "friend-feed-item";
  item.dataset.friendFeedItem = "true";

  const link = document.createElement("a");
  link.className = "friend-feed-link";
  link.href = entry.href;
  link.target = "_blank";
  link.rel = "noreferrer";

  const copy = document.createElement("span");
  copy.className = "friend-feed-copy";

  const author = document.createElement("span");
  author.className = "friend-feed-author";
  author.textContent = entry.authorName;

  const separator = document.createElement("span");
  separator.className = "friend-feed-separator";
  separator.setAttribute("aria-hidden", "true");
  separator.textContent = "-";

  const titleGroup = document.createElement("span");
  titleGroup.className = "friend-feed-title-group";

  const title = document.createElement("span");
  title.className = "friend-feed-title";
  title.textContent = entry.title;

  const arrow = document.createElement("span");
  arrow.className = "friend-feed-link-arrow";
  arrow.setAttribute("aria-hidden", "true");

  titleGroup.append(title, arrow);
  copy.append(author, separator, titleGroup);
  link.append(copy);

  if (entry.publishedAtIso && entry.publishedLabel) {
    const time = document.createElement("time");
    time.className = "friend-feed-date";
    time.dateTime = entry.publishedAtIso;
    time.textContent = entry.publishedLabel;
    link.append(time);
  }

  item.append(link);
  return item;
}

function readRenderedSignature(list: HTMLElement) {
  return Array.from(list.querySelectorAll<HTMLElement>(ITEM_SELECTOR))
    .map((item) => {
      const link = item.querySelector<HTMLAnchorElement>(LINK_SELECTOR);
      const author =
        item
          .querySelector<HTMLElement>(".friend-feed-author")
          ?.textContent?.trim() ?? "";
      const title =
        item
          .querySelector<HTMLElement>(".friend-feed-title")
          ?.textContent?.trim() ?? "";
      const time = item.querySelector<HTMLTimeElement>(".friend-feed-date");
      const href = sanitizeHttpHref(link?.getAttribute("href")) ?? "";
      return `${href}\t${author}\t${title}\t${time?.dateTime ?? ""}\t${time?.textContent?.trim() ?? ""}`;
    })
    .join("\n");
}

function buildEntriesSignature(entries: readonly HydratedFriendFeedEntry[]) {
  return entries
    .map(
      (entry) =>
        `${entry.href}\t${entry.authorName}\t${entry.title}\t${entry.publishedAtIso ?? ""}\t${entry.publishedLabel ?? ""}`,
    )
    .join("\n");
}

function parseHydratedEntries(payload: unknown): HydratedFriendFeedEntry[] {
  if (!payload || typeof payload !== "object") return [];
  const rawEntries = (payload as { entries?: unknown }).entries;
  if (!Array.isArray(rawEntries)) return [];

  const parsed: HydratedFriendFeedEntry[] = [];
  for (const raw of rawEntries) {
    if (!raw || typeof raw !== "object") continue;
    const candidate = raw as Record<string, unknown>;
    const title =
      typeof candidate.title === "string" ? candidate.title.trim() : "";
    const authorName =
      typeof candidate.authorName === "string"
        ? candidate.authorName.trim()
        : "";
    const href =
      typeof candidate.href === "string"
        ? sanitizeHttpHref(candidate.href)
        : null;
    if (!title || !href) continue;

    const publishedAtIso =
      typeof candidate.publishedAtIso === "string" &&
      candidate.publishedAtIso.trim()
        ? candidate.publishedAtIso.trim()
        : null;
    const publishedLabel =
      typeof candidate.publishedLabel === "string" &&
      candidate.publishedLabel.trim()
        ? candidate.publishedLabel.trim()
        : publishedAtIso
          ? publishedAtIso.slice(0, 10)
          : null;

    parsed.push({
      authorName,
      title,
      href,
      publishedAtIso,
      publishedLabel,
    });
  }

  return parsed;
}

async function hydrateFriendFeeds(
  roots: readonly HTMLElement[],
  signal: AbortSignal,
) {
  if (roots.length === 0) return;

  const endpoint =
    roots[0]?.dataset.friendFeedEndpoint?.trim() || DEFAULT_ENDPOINT;

  try {
    const response = await fetch(endpoint, {
      headers: { accept: "application/json" },
      signal,
    });
    if (signal.aborted || !response.ok) return;

    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("json")) return;

    const entries = parseHydratedEntries(await response.json());
    if (signal.aborted || entries.length === 0) return;

    for (const root of roots) {
      const list = root.querySelector<HTMLElement>(LIST_SELECTOR);
      if (!list || !list.isConnected) continue;

      const totalLimit = toPositiveInteger(
        root.dataset.friendFeedTotalLimit,
        48,
      );
      const nextEntries = entries.slice(0, totalLimit);
      if (readRenderedSignature(list) === buildEntriesSignature(nextEntries)) {
        continue;
      }

      list.replaceChildren(...nextEntries.map(createFriendFeedListItem));
      syncFriendFeedList(list);
    }
  } catch {
    // Keep the prerendered friend feed list if background refresh fails or aborts.
  }
}

export function initHomeShellFriendFeed() {
  const browserWindow = window as FriendFeedWindow;
  browserWindow.__homeShellFriendFeedCleanup?.();

  const roots = Array.from(
    document.querySelectorAll<HTMLElement>(ROOT_SELECTOR),
  );
  const lists = Array.from(
    document.querySelectorAll<HTMLElement>(LIST_SELECTOR),
  );

  lists.forEach(syncFriendFeedList);

  const controller = new AbortController();
  void hydrateFriendFeeds(roots, controller.signal);

  const handleMoreClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const moreButton = target.closest<HTMLButtonElement>(MORE_SELECTOR);
    const lessButton = target.closest<HTMLButtonElement>(LESS_SELECTOR);
    const controlButton = moreButton ?? lessButton;
    if (!controlButton) return;

    const root = controlButton.closest(ROOT_SELECTOR);
    const list = root?.querySelector<HTMLElement>(LIST_SELECTOR);
    if (!list) return;

    const initialCount = toPositiveInteger(
      list.dataset.friendFeedInitialCount,
      5,
    );
    const currentVisibleCount = Math.max(
      initialCount,
      toPositiveInteger(list.dataset.friendFeedVisibleCount, initialCount),
    );
    const revealCount = toPositiveInteger(
      list.dataset.friendFeedRevealCount,
      5,
    );
    const nextVisibleCount = moreButton
      ? currentVisibleCount + revealCount
      : initialCount;

    list.dataset.friendFeedVisibleCount = String(nextVisibleCount);
    syncFriendFeedList(list);
  };

  document.addEventListener("click", handleMoreClick);

  browserWindow.__homeShellFriendFeedCleanup = () => {
    controller.abort();
    document.removeEventListener("click", handleMoreClick);
    browserWindow.__homeShellFriendFeedCleanup = undefined;
  };
}
