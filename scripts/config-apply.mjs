import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { extract as extractTarball } from "tar";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const toTS = (obj) => JSON.stringify(obj, null, 2);

export const TEMPLATE_STARTER_PATHS = [
  "src/content/blog/template",
  "src/content/note/thoughts/first-note.mdx",
  "src/content/project/astro-star-template.mdx",
  "src/content/moment/template",
];

export const defaultArticleActions = {
  license: {
    name: "CC BY-NC-SA 4.0 - 非商业性使用 - 相同方式共享 4.0 国际",
    href: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
    statement:
      "商业转载请联系站长获得授权，非商业转载请注明本文出处及文章链接，您可以自由地在任何媒体以任何形式复制和分发作品，也可以修改和创作，但是分发衍生作品时必须采用相同的许可协议。",
  },
  reward: {
    wechatQrSrc: "",
    alipayQrSrc: "",
  },
};

const defaultLinkApplyOwner = {
  name: "Your Name",
  description: "A short line about your site.",
  href: "https://example.com",
  avatarSrc: "/avatar.svg",
};

const defaultSocialLinks = [
  {
    id: "mail",
    icon: "mail",
    name: "Mail",
    href: "mailto:hello@example.com",
    handle: "hello@example.com",
    enabled: true,
  },
  {
    id: "github",
    icon: "github",
    name: "GitHub",
    href: "https://github.com/your-name",
    handle: "your-name",
    enabled: true,
  },
  {
    id: "bilibili",
    icon: "bilibili",
    name: "Bilibili",
    href: "https://space.bilibili.com/000000",
    handle: "000000",
    enabled: true,
  },
  {
    id: "telegram",
    icon: "telegram",
    name: "Telegram",
    href: "https://t.me/your-name",
    handle: "your-name",
    enabled: true,
  },
];

const defaultSocialDisplay = {
  home: ["github", "mail"],
};

const defaultAlgoliaSiteSearchConfig = {
  applicationId: "",
  apiKey: "",
  indexName: "",
  attributes: {
    primaryText: "headline",
    secondaryText: "excerpt",
    tertiaryText: "url",
    url: "url",
    image: undefined,
  },
  darkMode: false,
};

export function normalizeArticleActions(articleActions = {}) {
  const input = articleActions ?? {};

  return {
    license: {
      name: input.license?.name ?? defaultArticleActions.license.name,
      href: input.license?.href ?? defaultArticleActions.license.href,
      statement:
        input.license?.statement ?? defaultArticleActions.license.statement,
    },
    reward: {
      wechatQrSrc: input.reward?.wechatQrSrc ?? "",
      alipayQrSrc: input.reward?.alipayQrSrc ?? "",
    },
  };
}

export function normalizeRssLanguage(input = {}) {
  const candidates = [
    input?.rss?.language,
    input?.site?.rssLanguage,
    input?.rssLanguage,
  ];

  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmedLanguage = candidate.trim();
    if (trimmedLanguage && /^[A-Za-z0-9-]+$/.test(trimmedLanguage)) {
      return trimmedLanguage;
    }
  }

  return "zh-cn";
}

export function normalizeSplitSiteConfig(input) {
  if (input?.site?.profile && input?.site?.site) {
    return normalizeSplitSiteConfig({
      ...input.site,
      rss: input.rss ?? input.site.rss,
      articleActions: input.articleActions ?? input.site.articleActions,
    });
  }

  const rssLanguage = normalizeRssLanguage(input);

  if (input?.profile && input?.site) {
    const siteUrl = input.site.url || "https://example.com";
    return {
      profile: {
        name: input.profile.name ?? "",
        avatarSrc: input.profile.avatarSrc || "/avatar.svg",
        bio: input.profile.bio ?? "",
        intro: input.profile.intro ?? "",
        signatureSvg: input.profile.signatureSvg ?? "",
      },
      site: {
        name: input.site.name ?? "",
        url: siteUrl,
        description: input.site.description ?? "",
        iconSrc: input.site.iconSrc || "/site-icon.svg",
        rssLanguage,
        startYear: input.site.startYear ?? new Date().getFullYear(),
        footer: input.site.footer ?? {
          name: input.site.name ?? "",
          repoHref: input.profile.githubUsername
            ? `https://github.com/${input.profile.githubUsername}`
            : siteUrl,
        },
        beian: input.site.beian ?? {
          icp: { text: "", href: "" },
          moe: { text: "", href: "" },
        },
        codeRainKeywords: input.site.codeRainKeywords ?? [],
        nav: input.site.nav ?? [],
      },
      articleActions: normalizeArticleActions(input.articleActions),
    };
  }

  const legacySite = input?.site ?? input ?? {};
  const legacyProfile = legacySite.profile ?? {};
  const legacyOwner = legacySite.owner ?? {};
  const siteUrl = legacySite.url || "https://example.com";

  return {
    profile: {
      name: legacyOwner.name ?? legacySite.name ?? "",
      avatarSrc: legacyProfile.avatarSrc || "/avatar.svg",
      bio: legacyProfile.bio ?? "",
      intro: legacyProfile.intro ?? "",
      signatureSvg: legacyProfile.signatureSvg ?? "",
    },
    site: {
      name: legacySite.name ?? "",
      url: siteUrl,
      description: legacySite.description ?? "",
      iconSrc: legacySite.iconSrc || "/site-icon.svg",
      rssLanguage,
      startYear: legacyOwner.startYear ?? new Date().getFullYear(),
      footer: legacySite.footer ?? {
        name: legacySite.name ?? "",
        repoHref: legacyProfile.githubUsername
          ? `https://github.com/${legacyProfile.githubUsername}`
          : siteUrl,
      },
      beian: legacySite.beian ?? {
        icp: { text: "", href: "" },
        moe: { text: "", href: "" },
      },
      codeRainKeywords: legacyProfile.codeRainKeywords ?? [],
      nav: legacySite.nav ?? [],
    },
    articleActions: normalizeArticleActions(
      input?.articleActions ?? legacySite.articleActions,
    ),
  };
}

export function normalizeLinksConfig(input = {}) {
  const links = input?.links ?? {};

  return {
    applyOwner:
      links.applyOwner ?? links.page?.applyOwner ?? defaultLinkApplyOwner,
    friendLinks: links.friendLinks ?? [],
    lostLinks: links.lostLinks ?? [],
  };
}

export function normalizeSocialConfig(input = {}) {
  const social = input?.social ?? {};
  const socialLinks =
    social.socialLinks ?? input?.socialLinks ?? defaultSocialLinks;
  const socialDisplay =
    social.socialDisplay ?? input?.socialDisplay ?? defaultSocialDisplay;

  return {
    socialLinks: socialLinks.map((item = {}) => ({
      id: item.id ?? "",
      icon: item.icon ?? item.id ?? "star",
      name: item.name ?? item.id ?? "Link",
      href: item.href ?? "",
      handle: item.handle ?? "",
      enabled: item.enabled ?? true,
    })),
    socialDisplay,
  };
}

export function normalizeSearchConfig(input = {}) {
  const search = input?.search ?? {};
  const siteSearchConfig =
    search.algoliaSiteSearchConfig ??
    input?.algoliaSiteSearchConfig ??
    defaultAlgoliaSiteSearchConfig;
  const attributes = siteSearchConfig.attributes ?? {};

  return {
    algoliaSiteSearchConfig: {
      applicationId: siteSearchConfig.applicationId ?? "",
      apiKey: siteSearchConfig.apiKey ?? "",
      indexName: siteSearchConfig.indexName ?? "",
      attributes: {
        primaryText:
          attributes.primaryText ||
          defaultAlgoliaSiteSearchConfig.attributes.primaryText,
        secondaryText: attributes.secondaryText,
        tertiaryText: attributes.tertiaryText,
        url: attributes.url,
        image: attributes.image,
      },
      darkMode: siteSearchConfig.darkMode ?? false,
    },
    algoliaCrawlerVerification:
      search.algoliaCrawlerVerification ??
      input?.algoliaCrawlerVerification ??
      "",
  };
}

/** writeFileSync with automatic parent directory creation */
function writeFileSyncSafe(filePath, data, encoding) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, data, encoding);
}

export async function applyConfig({ rootDir = ROOT, format = true } = {}) {
  // --- 1. Read user-config.json ---
  const jsonPath = resolve(rootDir, "src/data/user-config.json");
  if (!existsSync(jsonPath)) {
    console.error("Error: src/data/user-config.json not found.");
    console.error(
      'Copy user-config.example.json → user-config.json, edit it, then run "pnpm run config:apply".',
    );
    if (rootDir === ROOT) {
      process.exit(1);
    }
    throw new Error("src/data/user-config.json not found.");
  }

  const config = JSON.parse(readFileSync(jsonPath, "utf-8"));

  // --- 2. Generate src/config/site.ts ---
  const normalizedSiteConfig = normalizeSplitSiteConfig(config);

  writeFileSyncSafe(
    resolve(rootDir, "src/config/site.ts"),
    `export const site = ${toTS(normalizedSiteConfig)} as const;\n\nexport type SiteConfig = typeof site;\n`,
    "utf-8",
  );
  console.log("Written: src/config/site.ts");

  // --- 3. Generate src/config/links.ts ---
  const normalizedLinksConfig = normalizeLinksConfig(config);

  writeFileSyncSafe(
    resolve(rootDir, "src/config/links.ts"),
    [
      `export interface FriendLinkItem {`,
      `  name: string;`,
      `  description: string;`,
      `  href: string;`,
      `  avatarSrc: string;`,
      `}`,
      ``,
      `export interface LostLinkItem {`,
      `  name: string;`,
      `  description: string;`,
      `  href: string;`,
      `}`,
      ``,
      `export interface LinkApplyOwner {`,
      `  name: string;`,
      `  description: string;`,
      `  href: string;`,
      `  avatarSrc: string;`,
      `}`,
      ``,
      `export const linkApplyOwner = ${toTS(normalizedLinksConfig.applyOwner)} satisfies LinkApplyOwner;`,
      ``,
      `export const friendLinks: readonly FriendLinkItem[] = ${toTS(normalizedLinksConfig.friendLinks)} satisfies readonly FriendLinkItem[];`,
      ``,
      `export const lostLinks: readonly LostLinkItem[] = ${toTS(normalizedLinksConfig.lostLinks)} satisfies readonly LostLinkItem[];`,
      ``,
    ].join("\n"),
    "utf-8",
  );
  console.log("Written: src/config/links.ts");

  // --- 4. Generate src/config/social.ts ---
  const normalizedSocialConfig = normalizeSocialConfig(config);

  writeFileSyncSafe(
    resolve(rootDir, "src/config/social.ts"),
    [
      `import type { SocialLinkId, SocialLinkItem } from "../types/social";`,
      ``,
      `export const socialLinks: readonly SocialLinkItem[] = ${toTS(normalizedSocialConfig.socialLinks)} satisfies readonly SocialLinkItem[];`,
      ``,
      `export const socialDisplay = ${toTS(normalizedSocialConfig.socialDisplay)} as const satisfies Record<string, readonly SocialLinkId[]>;`,
      ``,
    ].join("\n"),
    "utf-8",
  );
  console.log("Written: src/config/social.ts");

  // --- 5. Generate src/config/search.ts ---
  const normalizedSearchConfig = normalizeSearchConfig(config);

  writeFileSyncSafe(
    resolve(rootDir, "src/config/search.ts"),
    [
      `export interface AlgoliaSiteSearchConfig {`,
      `  applicationId: string;`,
      `  apiKey: string;`,
      `  indexName: string;`,
      `  attributes: {`,
      `    primaryText: string;`,
      `    secondaryText?: string;`,
      `    tertiaryText?: string;`,
      `    url?: string;`,
      `    image?: string;`,
      `  };`,
      `  darkMode: boolean;`,
      `}`,
      ``,
      `export const algoliaSiteSearchConfig = ${toTS(normalizedSearchConfig.algoliaSiteSearchConfig)} satisfies AlgoliaSiteSearchConfig;`,
      ``,
      `export const algoliaCrawlerVerification = ${toTS(normalizedSearchConfig.algoliaCrawlerVerification)};`,
      ``,
      `export const isAlgoliaSiteSearchConfigured = Boolean(`,
      `  algoliaSiteSearchConfig.applicationId &&`,
      `  algoliaSiteSearchConfig.apiKey &&`,
      `  algoliaSiteSearchConfig.indexName,`,
      `);`,
      ``,
    ].join("\n"),
    "utf-8",
  );
  console.log("Written: src/config/search.ts");

  // --- 6. Clean template starter content & extract content archive ---
  const tarPath = resolve(rootDir, "src/data/user-content.tar.gz");
  if (existsSync(tarPath)) {
    for (const starterPath of TEMPLATE_STARTER_PATHS) {
      rmSync(resolve(rootDir, starterPath), {
        recursive: true,
        force: true,
      });
    }
    const thoughtsDir = resolve(rootDir, "src/content/note/thoughts");
    if (existsSync(thoughtsDir) && readdirSync(thoughtsDir).length === 0) {
      rmSync(thoughtsDir, { recursive: true, force: true });
    }

    await extractTarball({
      cwd: rootDir,
      file: tarPath,
      gzip: true,
    });
    console.log("Extracted: src/data/user-content.tar.gz");
  } else {
    console.log("No user-content.tar.gz found, skipping content restore.");
  }

  // --- 7. Format modified files with prettier ---
  const filesToFormat = [
    "src/config/site.ts",
    "src/config/links.ts",
    "src/config/social.ts",
    "src/config/search.ts",
  ];

  if (format) {
    const prettierTargets =
      rootDir === ROOT
        ? filesToFormat
        : filesToFormat.map((file) => resolve(rootDir, file));

    try {
      execFileSync(
        "pnpm",
        ["exec", "prettier", "--write", ...prettierTargets],
        {
          cwd: ROOT,
          stdio: "inherit",
        },
      );
      console.log("Formatted with prettier.");
    } catch {
      console.warn(
        "Warning: prettier formatting failed (files are still valid).",
      );
    }
  }

  console.log("\nApply complete!");
  return {
    site: normalizedSiteConfig,
    links: normalizedLinksConfig,
    social: normalizedSocialConfig,
    search: normalizedSearchConfig,
  };
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  existsSync(process.argv[1]) &&
  realpathSync(resolve(process.argv[1])) ===
    realpathSync(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  await applyConfig();
}
