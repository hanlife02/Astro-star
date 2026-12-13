import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  realpathSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { create as createTarball } from "tar";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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

const defaultExampleNav = [
  { label: "About", href: "/about/" },
  { label: "Blog", href: "/blog/" },
  { label: "Note", href: "/note/" },
  { label: "Project", href: "/project/" },
  { label: "Moment", href: "/moment/" },
  { label: "Links", href: "/links/" },
];

const defaultExampleSocialLinks = [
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

const defaultAlgoliaAttributes = {
  primaryText: "headline",
  secondaryText: "excerpt",
  tertiaryText: "url",
  url: "url",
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

export function normalizeSplitSiteConfig(input) {
  if (input?.profile && input?.site) {
    return {
      profile: {
        name: input.profile.name ?? "",
        avatarSrc: input.profile.avatarSrc ?? "",
        bio: input.profile.bio ?? "",
        intro: input.profile.intro ?? "",
        signatureSvg: input.profile.signatureSvg ?? "",
      },
      site: {
        name: input.site.name ?? "",
        url: input.site.url ?? "",
        description: input.site.description ?? "",
        iconSrc: input.site.iconSrc ?? "",
        startYear: input.site.startYear ?? new Date().getFullYear(),
        footer: input.site.footer ?? {
          name: input.site.name ?? "",
          repoHref: input.profile.githubUsername
            ? `https://github.com/${input.profile.githubUsername}`
            : (input.site.url ?? ""),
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

  const legacyProfile = input?.profile ?? {};
  const legacyOwner = input?.owner ?? {};

  return {
    profile: {
      name: legacyOwner.name ?? input?.name ?? "",
      avatarSrc: legacyProfile.avatarSrc ?? "",
      bio: legacyProfile.bio ?? "",
      intro: legacyProfile.intro ?? "",
      signatureSvg: legacyProfile.signatureSvg ?? "",
    },
    site: {
      name: input?.name ?? "",
      url: input?.url ?? "",
      description: input?.description ?? "",
      iconSrc: input?.iconSrc ?? "",
      startYear: legacyOwner.startYear ?? new Date().getFullYear(),
      footer: input?.footer ?? {
        name: input?.name ?? "",
        repoHref: legacyProfile.githubUsername
          ? `https://github.com/${legacyProfile.githubUsername}`
          : (input?.url ?? ""),
      },
      beian: input?.beian ?? {
        icp: { text: "", href: "" },
        moe: { text: "", href: "" },
      },
      codeRainKeywords: legacyProfile.codeRainKeywords ?? [],
      nav: input?.nav ?? [],
    },
    articleActions: normalizeArticleActions(input?.articleActions),
  };
}

export function extractRssLanguage(siteConfig, rootDir = ROOT) {
  const configuredLanguage =
    siteConfig?.site?.rssLanguage ?? siteConfig?.rssLanguage;
  if (typeof configuredLanguage === "string") {
    const trimmed = configuredLanguage.trim();
    if (trimmed && /^[A-Za-z0-9-]+$/.test(trimmed)) {
      return trimmed;
    }
  }

  const rssPath = resolve(rootDir, "src/pages/rss.xml.ts");
  if (existsSync(rssPath)) {
    const rssContent = readFileSync(rssPath, "utf-8");
    const langMatch = rssContent.match(/<language>([\w-]+)<\/language>/);
    if (langMatch?.[1]) {
      return langMatch[1];
    }
  }

  return "zh-cn";
}

function isTopLevelConfigObject(value) {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    ("profile" in value ||
      "site" in value ||
      "links" in value ||
      "social" in value ||
      "search" in value ||
      "rss" in value ||
      "articleActions" in value),
  );
}

function sanitizeGenericValue(value) {
  if (Array.isArray(value)) {
    return [];
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        sanitizeGenericValue(item),
      ]),
    );
  }
  return typeof value === "string" ? "" : value;
}

// The example file must stay a buildable structural skeleton: keep required
// placeholder defaults while blanking personal data (beian, keys, QR codes, links).
export function sanitizeConfigValue(value) {
  if (!isTopLevelConfigObject(value)) {
    return sanitizeGenericValue(value);
  }

  const startYear =
    typeof value.site?.startYear === "number"
      ? value.site.startYear
      : new Date().getFullYear();

  return {
    profile: {
      name: "Astro-star",
      avatarSrc: "/avatar.svg",
      bio: "A short line about you.",
      intro:
        "Hi, I am building a personal site with Astro-star. Replace this introduction with your own profile, interests, and current work.",
      signatureSvg: "",
    },
    site: {
      name: "Astro-star",
      url: "https://example.com",
      description:
        "A personal site template for blogs, notes, projects, comments, and friend links.",
      iconSrc: "/site-icon.svg",
      startYear,
      footer: {
        name: "Astro-star",
        repoHref: "https://github.com/your-name/Astro-star",
      },
      beian: {
        icp: { text: "", href: "" },
        moe: { text: "", href: "" },
      },
      codeRainKeywords: ["Astro", "TypeScript", "Markdown", "MDX", "RSS"],
      nav: defaultExampleNav.map((item) => ({ ...item })),
    },
    articleActions: {
      license: { ...defaultArticleActions.license },
      reward: {
        wechatQrSrc: "",
        alipayQrSrc: "",
      },
    },
    links: {
      applyOwner: {
        name: "Your Name",
        description: "A short line about your site.",
        href: "https://example.com",
        avatarSrc: "/avatar.svg",
      },
      friendLinks: [],
      lostLinks: [],
    },
    social: {
      socialLinks: defaultExampleSocialLinks.map((item) => ({ ...item })),
      socialDisplay: {
        home: ["github", "mail"],
      },
    },
    search: {
      algoliaSiteSearchConfig: {
        applicationId: "",
        apiKey: "",
        indexName: "",
        attributes: { ...defaultAlgoliaAttributes },
        darkMode: false,
      },
      algoliaCrawlerVerification: "",
    },
    rss: {
      language: "zh-cn",
    },
  };
}

export async function extractConfig({ rootDir = ROOT } = {}) {
  // --- 1. Import TS configs ---
  const importConfigModule = (relativePath) =>
    import(pathToFileURL(resolve(rootDir, relativePath)).href);

  const { site } = await importConfigModule("src/config/site.ts");
  const { linkApplyOwner, friendLinks, lostLinks } = await importConfigModule(
    "src/config/links.ts",
  );
  const { socialLinks, socialDisplay } = await importConfigModule(
    "src/config/social.ts",
  );
  const { algoliaSiteSearchConfig, algoliaCrawlerVerification } =
    await importConfigModule("src/config/search.ts");

  // --- 2. Extract RSS language (from site.site.rssLanguage, fallback to rss.xml.ts) ---
  const rssLanguage = extractRssLanguage(site, rootDir);

  // --- 3. Build unified config object ---
  const normalizedSiteConfig = normalizeSplitSiteConfig(site);

  const config = {
    profile: normalizedSiteConfig.profile,
    site: normalizedSiteConfig.site,
    articleActions: normalizedSiteConfig.articleActions,
    links: {
      applyOwner: linkApplyOwner,
      friendLinks,
      lostLinks,
    },
    social: {
      socialLinks,
      socialDisplay,
    },
    search: {
      algoliaSiteSearchConfig,
      algoliaCrawlerVerification,
    },
    rss: { language: rssLanguage },
  };

  // --- 4. Write user-config.json & user-config.example.json ---
  const dataDir = resolve(rootDir, "src/data");
  mkdirSync(dataDir, { recursive: true });

  const jsonStr = JSON.stringify(config, null, 2) + "\n";
  writeFileSync(resolve(dataDir, "user-config.json"), jsonStr, "utf-8");
  console.log("Written: src/data/user-config.json");

  const exampleConfig = sanitizeConfigValue(config);
  const exampleStr = JSON.stringify(exampleConfig, null, 2) + "\n";
  writeFileSync(
    resolve(dataDir, "user-config.example.json"),
    exampleStr,
    "utf-8",
  );
  console.log("Written: src/data/user-config.example.json (sanitized)");

  // --- 5. Pack content & public assets into tar.gz ---
  const packPaths = [
    "src/content/page",
    "src/content/blog",
    "src/content/note",
    "src/content/project",
    "src/content/moment",
    "public/avatar.svg",
    "public/avatar.webp",
    "public/friend-avatars",
    "public/site-icon.svg",
    "public/figures",
    "public/reward",
  ].filter((p) => existsSync(resolve(rootDir, p)));

  if (packPaths.length > 0) {
    await createTarball(
      {
        cwd: rootDir,
        file: resolve(dataDir, "user-content.tar.gz"),
        gzip: true,
        portable: true,
      },
      packPaths,
    );
    console.log("Written: src/data/user-content.tar.gz");
  } else {
    console.log("No content paths found, skipping archive.");
  }

  console.log("\nExtract complete!");
  return { config, exampleConfig };
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  existsSync(process.argv[1]) &&
  realpathSync(resolve(process.argv[1])) ===
    realpathSync(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  await extractConfig();
}
