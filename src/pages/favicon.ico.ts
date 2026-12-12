import type { APIRoute } from "astro";
import { site } from "../config/site";

const DEFAULT_FAVICON_SRC = "/site-icon.svg";
const FAVICON_CACHE_QUERY = "v=20260521";

export function resolveFaviconHref(
  rawIconSrc: string,
  siteUrl: string = site.site.url,
) {
  const candidate = rawIconSrc.trim() || DEFAULT_FAVICON_SRC;
  const baseUrl = siteUrl || "https://astro-star.invalid";

  let isSelfFavicon = false;
  try {
    const baseOrigin = new URL(baseUrl).origin;
    const parsed = new URL(candidate, baseUrl);
    isSelfFavicon =
      parsed.origin === baseOrigin && parsed.pathname === "/favicon.ico";
  } catch {
    isSelfFavicon = candidate.split(/[?#]/, 1)[0] === "/favicon.ico";
  }

  const resolvedIcon = isSelfFavicon ? DEFAULT_FAVICON_SRC : candidate;
  return resolvedIcon.includes("?")
    ? resolvedIcon
    : `${resolvedIcon}?${FAVICON_CACHE_QUERY}`;
}

export const GET: APIRoute = ({ redirect }) => {
  const iconHref = resolveFaviconHref(site.site.iconSrc);

  return redirect(iconHref, 302);
};
