---
order: 20
---

# Configuration Modification

All structured site configuration files live under `src/config/`. There are 4 files in total (`site.ts`, `social.ts`, `links.ts`, and `search.ts`).

Prose content, headings, timelines, and friend-link application rules for fixed pages live directly in `src/content/page/about.mdx` and `src/content/page/links.mdx`.

## 1. site.ts -- Global Site Configuration

Modify personal profile fields, global site metadata, footer copyright, ICP filing links, navigation items, and article footer actions.

Personal profile (`profile`):

```ts
profile: {
  name: 'Astro-star', // Display name
  avatarSrc: '/avatar.svg', // Avatar path under public/ (e.g. /avatar.svg or /avatar.webp)
  bio: 'A short line about you.', // One-line bio
  intro:
    'Hi, I am building a personal site with Astro-star. Replace this introduction with your own profile, interests, and current work.', // Homepage self-introduction
  signatureSvg: '<svg ...>...</svg>' // Top-left signature SVG markup
}
```

Social accounts (email, GitHub, Bilibili, Telegram, Instagram) are configured in `src/config/social.ts`. Homepage CodeTime coding statistics are enabled automatically when the `CODETIME_TOKEN` environment variable is configured during build and runtime.

Site metadata (`site`):

```ts
site: {
  name: 'Astro-star', // Site name
  url: 'https://example.com', // Canonical site URL
  description:
    'A personal site template for blogs, notes, projects, comments, and friend links.', // Default SEO description
  iconSrc: '/site-icon.svg', // Favicon / site icon under public/
  startYear: 2026, // Year the site was founded
  footer: {
    name: 'Astro-star', // Footer copyright name
    repoHref: 'https://github.com/hanlife02/Astro-star' // Link opened by the footer copyright badge
  },
  beian: {
    icp: {
      text: '', // Leave text and href as "" when unused
      href: ''
    },
    moe: {
      text: '', // Leave text and href as "" when unused
      href: ''
    }
  },
  codeRainKeywords: [
    'Astro',
    'TypeScript',
    'Markdown',
    'MDX',
    'RSS',
    'Blog',
    'Notes',
    'Projects',
    'Open Web'
  ], // Keywords displayed in the code-rain background
  nav: [
    { label: 'About', href: '/about/' },
    { label: 'Blog', href: '/blog/' },
    { label: 'Note', href: '/note/' },
    { label: 'Project', href: '/project/' },
    { label: 'Moment', href: '/moment/' },
    { label: 'Links', href: '/links/' }
  ]
}
```

When you do not need ICP or Moe filing links, simply leave `text: ''` and `href: ''` empty; the footer automatically hides empty filing entries.

Article footer actions (`articleActions`):

```ts
articleActions: {
  license: {
    name: 'CC BY-NC-SA 4.0 - NonCommercial-ShareAlike 4.0 International', // License name
    href: 'https://creativecommons.org/licenses/by-nc-sa/4.0/', // License URL
    statement:
      'For commercial reuse, contact the site owner for authorization. For non-commercial reuse, cite the source and article link. You may copy, distribute, modify, and build upon the work, but derivative works must use the same license.' // Copyright statement shown on hover
  },
  reward: {
    wechatQrSrc: '', // e.g. '/reward/wechat.png' stored under public/reward/
    alipayQrSrc: '' // e.g. '/reward/alipay.png' stored under public/reward/
  }
}
```

If both `wechatQrSrc` and `alipayQrSrc` are empty, the reward button is hidden. If only one is configured, only that QR code is shown.

## 2. social.ts -- Social Links Configuration

Configure social accounts and which links appear on the homepage.

```ts
import type { SocialLinkId, SocialLinkItem } from '../types/social'

export const socialLinks: readonly SocialLinkItem[] = [
  {
    id: 'mail',
    icon: 'mail',
    name: 'Mail',
    href: 'mailto:hello@example.com',
    handle: 'hello@example.com',
    enabled: true
  },
  {
    id: 'github',
    icon: 'github',
    name: 'GitHub',
    href: 'https://github.com/your-name',
    handle: 'your-name',
    enabled: true
  },
  {
    id: 'bilibili',
    icon: 'bilibili',
    name: 'Bilibili',
    href: 'https://space.bilibili.com/000000',
    handle: '000000',
    enabled: true
  },
  {
    id: 'telegram',
    icon: 'telegram',
    name: 'Telegram',
    href: 'https://t.me/your-name',
    handle: 'your-name',
    enabled: true
  }
] satisfies readonly SocialLinkItem[]

export const socialDisplay = {
  home: ['github', 'mail']
} as const satisfies Record<string, readonly SocialLinkId[]>
```

- Supported `id` / `icon` values: `mail`, `github`, `bilibili`, `telegram`, `instagram`.
- Set `enabled: false` to disable a social entry globally.
- `handle` is optional display/integration metadata (for example, the `github` `handle` powers the homepage GitHub contribution heatmap, and the `mail` `handle` provides the contact email).
- `socialDisplay.home` selects up to 4 enabled social links to render in the homepage profile area.

## 3. links.ts -- Friend Links Data Configuration

`src/content/page/about.mdx` and `src/content/page/links.mdx` hold the prose, headings, timelines, and application rules for the About and Links pages. `src/config/links.ts` only stores structured friend-link data and exports `linkApplyOwner`, `friendLinks`, and `lostLinks`.

Owner application card (`linkApplyOwner`, rendered by `<LinkOwnerInfo />` in `src/content/page/links.mdx`):

```ts
export const linkApplyOwner = {
  name: 'Astro-star',
  description: 'A personal site built with Astro-star.',
  href: 'https://example.com',
  avatarSrc: 'https://example.com/avatar.svg'
} satisfies LinkApplyOwner
```

Active friend links (`friendLinks`):

```ts
export const friendLinks = [
  {
    name: 'Example Site',
    description: 'A sample friend link. Replace it with your own links.',
    href: 'https://example.org',
    avatarSrc: 'https://example.org/avatar.svg' // External HTTPS URL or local /friend-avatars/ asset
  }
] satisfies readonly FriendLinkItem[]
```

Temporarily unreachable links (`lostLinks`, no `avatarSrc` field needed):

```ts
export const lostLinks = [
  {
    name: 'Example Offline Site',
    description: 'A placeholder entry for links that are temporarily offline.',
    href: 'https://example.com/offline'
  }
] satisfies readonly LostLinkItem[]
```

## 4. search.ts -- Algolia Search Configuration (Optional)

Configure Algolia SiteSearch parameters and optional crawler verification (see [Algolia Integration](./algolia.md)):

```ts
export const algoliaSiteSearchConfig = {
  applicationId: '', // Algolia Application ID
  apiKey: '', // Public Search-Only API Key
  indexName: '', // Algolia index name
  attributes: {
    primaryText: 'headline', // Primary result title attribute
    secondaryText: 'excerpt', // Secondary snippet attribute
    tertiaryText: 'url', // Tertiary URL line attribute
    url: 'url', // Result destination URL attribute
    image: undefined // Optional result thumbnail attribute
  },
  darkMode: false // Force dark mode for the search modal
} satisfies AlgoliaSiteSearchConfig

export const algoliaCrawlerVerification = '' // Optional token emitted in /robots.txt for Algolia Crawler
```

If any of `applicationId`, `apiKey`, or `indexName` is left empty, the site automatically hides the search entry.
