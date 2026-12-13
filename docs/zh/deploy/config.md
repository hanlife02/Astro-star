---
order: 20
---

# 配置修改

所有结构化站点配置文件均位于 `src/config/` 目录下，共 4 个文件（`site.ts`、`social.ts`、`links.ts`、`search.ts`）。

关于页与友链页的正文段落、章节标题、时间线及友链申请规则等文案直接维护在 `src/content/page/about.mdx` 和 `src/content/page/links.mdx` 中。

## 1. site.ts — 站点全局配置

修改个人信息、站点全局元数据、页脚版权、备案链接、导航栏与文章末尾操作。

个人信息（`profile`）：

```ts
profile: {
  name: 'Astro-star', // 展示名称
  avatarSrc: '/avatar.svg', // 头像路径，放在 public/ 下（如 /avatar.svg 或 /avatar.webp）
  bio: 'A short line about you.', // 一句话简介
  intro:
    'Hi, I am building a personal site with Astro-star. Replace this introduction with your own profile, interests, and current work.', // 首页自我介绍
  signatureSvg: '<svg ...>...</svg>' // 左上角签名 SVG 代码
}
```

社交账号（邮箱、GitHub、B 站、Telegram、Instagram）统一在 `src/config/social.ts` 中配置；首页 CodeTime 编码时长统计通过构建与运行时的环境变量 `CODETIME_TOKEN` 自动启用，无需写入 `site.ts`。

站点信息（`site`）：

```ts
site: {
  name: 'Astro-star', // 站点名称
  url: 'https://example.com', // 站点规范 URL
  description:
    'A personal site template for blogs, notes, projects, comments, and friend links.', // 默认 SEO 描述
  iconSrc: '/site-icon.svg', // 站点图标，放在 public/ 下
  startYear: 2026, // 建站年份
  footer: {
    name: 'Astro-star', // 页脚版权署名
    repoHref: 'https://github.com/hanlife02/Astro-star' // 点击页脚版权跳转的链接
  },
  beian: {
    icp: {
      text: '', // 不需要备案时将 text 和 href 保持为空字符串 "" 即可
      href: ''
    },
    moe: {
      text: '', // 不需要萌备时将 text 和 href 保持为空字符串 "" 即可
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
  ], // 代码雨背景显示的关键字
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

不需要 ICP 备案或萌 ICP 备案时，将对应项的 `text: ''` 与 `href: ''` 留空即可，页脚会自动隐藏空备案项。

文章末尾操作（`articleActions`）：

```ts
articleActions: {
  license: {
    name: 'CC BY-NC-SA 4.0 - 非商业性使用 - 相同方式共享 4.0 国际', // 版权协议名称
    href: 'https://creativecommons.org/licenses/by-nc-sa/4.0/', // 协议链接
    statement:
      '商业转载请联系站长获得授权，非商业转载请注明本文出处及文章链接，您可以自由地在任何媒体以任何形式复制和分发作品，也可以修改和创作，但是分发衍生作品时必须采用相同的许可协议。' // 悬停显示的版权说明
  },
  reward: {
    wechatQrSrc: '', // 微信赞赏二维码，例如 '/reward/wechat.png'（图片放在 public/reward/ 下）
    alipayQrSrc: '' // 支付宝赞赏二维码，例如 '/reward/alipay.png'（图片放在 public/reward/ 下）
  }
}
```

如果 `wechatQrSrc` 和 `alipayQrSrc` 都为空，文章末尾不会显示赞赏按钮；只配置其中一个时，仅展示对应的二维码。

## 2. social.ts — 社交链接配置

配置全站社交账号以及首页展示的社交图标列表。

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

- 支持的 `id` / `icon` 类型：`mail`、`github`、`bilibili`、`telegram`、`instagram`。
- 将 `enabled` 设为 `false` 可全局隐藏对应社交链接。
- `handle` 为可选账号标识（例如 `github` 的 `handle` 用于驱动首页 GitHub 贡献热力图，`mail` 的 `handle` 用于提供联系邮箱）。
- `socialDisplay.home` 控制首页个人资料区展示的社交图标顺序（最多展示 4 个已启用项）。

## 3. links.ts — 友链数据配置

关于页与友链页的正文文案、标题、时间线和申请规则直接写在 `src/content/page/about.mdx` 与 `src/content/page/links.mdx` 中；`src/config/links.ts` 仅维护结构化友链数据，并导出 `linkApplyOwner`、`friendLinks` 和 `lostLinks`。

本站友链申请名片（`linkApplyOwner`，由 `src/content/page/links.mdx` 中的 `<LinkOwnerInfo />` 渲染）：

```ts
export const linkApplyOwner = {
  name: 'Astro-star',
  description: 'A personal site built with Astro-star.',
  href: 'https://example.com',
  avatarSrc: 'https://example.com/avatar.svg'
} satisfies LinkApplyOwner
```

正常友链列表（`friendLinks`）：

```ts
export const friendLinks = [
  {
    name: 'Example Site',
    description: 'A sample friend link. Replace it with your own links.',
    href: 'https://example.org',
    avatarSrc: 'https://example.org/avatar.svg' // 支持 HTTPS 外链或本地 /friend-avatars/ 资源
  }
] satisfies readonly FriendLinkItem[]
```

暂时失联的链接列表（`lostLinks`，无需 `avatarSrc` 字段）：

```ts
export const lostLinks = [
  {
    name: 'Example Offline Site',
    description: 'A placeholder entry for links that are temporarily offline.',
    href: 'https://example.com/offline'
  }
] satisfies readonly LostLinkItem[]
```

## 4. search.ts — Algolia 搜索配置（非必须）

配置 Algolia SiteSearch 参数与可选的爬虫校验标识（接入方式参考 [Algolia 接入](./algolia.md)）：

```ts
export const algoliaSiteSearchConfig = {
  applicationId: '', // Algolia Application ID
  apiKey: '', // 可公开的 Search-Only API Key
  indexName: '', // Algolia 索引名称
  attributes: {
    primaryText: 'headline', // 搜索结果主标题字段
    secondaryText: 'excerpt', // 搜索结果摘要字段
    tertiaryText: 'url', // 搜索结果第三行 URL 字段
    url: 'url', // 结果跳转链接字段
    image: undefined // 可选的结果缩略图字段
  },
  darkMode: false // 搜索弹窗是否强制使用暗色模式
} satisfies AlgoliaSiteSearchConfig

export const algoliaCrawlerVerification = '' // 可选：输出到 /robots.txt 供 Algolia Crawler 校验的令牌
```

如果不需要站内搜索，将 `applicationId`、`apiKey`、`indexName` 任意一项留空，系统会自动隐藏搜索入口。
