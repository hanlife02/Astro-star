import { isArticleOutdated } from "../utils/article-outdated";

export function syncArticleOutdatedNotices(
  root: ParentNode = document,
  now: Date = new Date(),
): void {
  const notices = root.querySelectorAll<HTMLElement>(
    "[data-article-outdated-notice]",
  );

  notices.forEach((notice) => {
    const lastUpdated = notice.getAttribute("data-last-updated");
    notice.hidden = !isArticleOutdated(lastUpdated, now);
  });
}

export function initHomeShellArticleOutdated(): void {
  syncArticleOutdatedNotices();
}
