---
order: 10
---

# Creating Content

## Directory Structure

```text
src/content/
├── blog/
├── note/
├── project/
├── moment/
└── page/
```

`blog` is for blog posts, `note` is for notes, `project` is for projects, `moment` is for the photo gallery, and `page` is for fixed pages (e.g. about, links).

## Content Organization

Directories under `blog/`, `note/`, and `project/` organize source files only. They do not create category pages or category navigation. Use `tags` as the only content classification and navigation system.

The optional `type` field may be kept as article display metadata in frontmatter, but it does not create a category route.

## Articles

Files in `md` or `mdx` format are supported.

Recommended frontmatter for `blog` and `note`:

```md
---
routeSlug: 'deploy-astro-star'
title: 'Astro-star Deployment Log'
description: 'A record of the process from build to server launch.'
createdAt: '2026-05-03 20:30'
updatedAt: '2026-05-03 20:30'
type: 'Building'
tags:
  - Astro
  - Building
---
```

| Variables   | Description                                                                            |
| ----------- | -------------------------------------------------------------------------------------- |
| routeSlug   | Defines the end of the article URL                                                     |
| title       | Article title                                                                          |
| description | Article description                                                                    |
| createdAt   | Creation date. Auto-generated from git if absent; generally not needed                 |
| updatedAt   | Update date. Same as `createdAt`; generally not needed                                 |
| type        | Optional article category/display metadata; retained in frontmatter without navigation |
| tags        | Optional list of article tags; the only content classification and navigation system   |

`tags` must be a YAML list. Values are trimmed and deduplicated case-insensitively; each tag gets a stable URL such as `/blog/tag/astro/`.

## Project Page Frontmatter

```md
---
routeSlug: 'my-project'
title: 'My Project'
description: 'A short project description.'
createdAt: '2026-06-15 23:05:26'
projectUrl: 'https://github.com/your-name/my-project'
docUrl: 'https://example.com/docs'
published: true
tags:
  - Astro
  - Template
---
```

| Field      | Description                                   |
| ---------- | --------------------------------------------- |
| projectUrl | Project URL (only shown on project page)      |
| docUrl     | Project docs URL (only shown on project page) |
| published  | Set to `false` to hide as draft               |
| tags       | Optional list of project tags                 |

## Moment Frontmatter

For photo entries under `src/content/moment/` (local original photos automatically extract EXIF capture time, device, lens, ISO, 35mm focal length, EV, aperture, shutter speed, GPS coordinates, resolution, file size, format, and color profile at build time; frontmatter fields can supplement or override any item):

```md
---
title: 'Starlight over the Ridge'
image: './images/01-starlight-observatory.webp'
alt: 'Midnight sky above a silhouetted mountain ridge'
takenAt: '2026-03-18 23:42'
location: 'Observatory Hill · Nagano'
latitude: 35.9432
longitude: 138.4718
altitude: 1920
device: 'Apple iPhone 16 Pro'
lens: 'Main Camera — 24 mm ƒ/1.78'
iso: 640
focalLength: 24
ev: -0.3
aperture: 1.78
shutter: '3.0'
dimensions: '8064 × 6048'
megapixels: 48
format: 'ProRAW'
fileSize: '54.6 MB'
colorSpace: 'Display P3'
hdr: true
livePhoto: false
mode: 'Night Mode'
album: 'Night'
featured: true
caption: 'Clear air after midnight above the ridge line.'
---
```

| Field                                         | Description                                                                                                                       |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| title                                         | Photo title (**required**)                                                                                                        |
| image                                         | Local `./images/...` file, root-relative `/...` path, or `http(s)://` URL (**required**)                                          |
| alt / caption                                 | Accessible description (`alt` falls back to `title`) and hover/lightbox caption                                                   |
| takenAt                                       | Capture timestamp (`YYYY-MM-DD` or `YYYY-MM-DD HH:mm`), prioritized over EXIF & Git time                                          |
| location / coordinates / latitude / longitude | Location label and GPS coordinates (`altitude` also supported)                                                                    |
| device / camera / lens                        | Device model (e.g. `Apple iPhone 16 Pro`) and lens specification                                                                  |
| iso / focalLength / ev / aperture / shutter   | Apple Photos 5-item exposure strip (auto-formatted as `ISO`, `mm`, `ev`, `ƒ/`, `s`)                                               |
| megapixels / dimensions / format / fileSize   | Image specs and `colorSpace` (e.g. `48 MP`, `8064 × 6048`, `HEIF`, `Display P3`)                                                  |
| livePhoto / hdr / raw / mode / album          | Mode & media badges (`LIVE`, `HDR`, `RAW`/`ProRAW`, `Night Mode`, album pill)                                                     |
| featured / aspect / published                 | Featured star frame, ratio override (`auto` keeps native Masonry ratio, or `landscape`/`portrait`/`square`/`wide`), or draft flag |

## Fixed Page Frontmatter

For pages under `src/content/page/` (e.g. `about.mdx`, `links.mdx`):

```md
---
title: About Me
heading: About
description: This page introduces me and this site.
background: code-rain
tocTitle: On this page
---
```

- `title` is **required** (non-empty string) for `page` entries.
- `heading`, `description`, `createdAt`, `updatedAt`, `background`, and `tocTitle` are optional.
- `background` options: `home` (homepage ambient background), `code-rain` (code rain background), `constellation` (constellation connection background), `content` (paper-style content background), `moment` (interactive long-exposure starlight background).

## Common Fields Reference

| Field       | Description                                                 |
| ----------- | ----------------------------------------------------------- |
| routeSlug   | URL slug, recommended lowercase English with hyphens        |
| title       | Page title                                                  |
| description | Summary, used in list pages and SEO                         |
| createdAt   | Creation time, falls back to Git record or file system time |
| updatedAt   | Update time, same fallback as `createdAt`                   |
| type        | Optional article category/display metadata                  |
| projectUrl  | Project URL (only shown on project page)                    |
| docUrl      | Project docs URL (only shown on project page)               |
| image       | Social share image / SEO image                              |
| published   | Set to `false` to hide as draft                             |
| tags        | Optional list of tags used in article and tag navigation    |

For `blog`, `note`, and `project`, frontmatter fields are optional at the schema level (omitted fields fall back to file path, filename, body content, or Git timestamps), while `moment` entries require `title` and `image`, and `page` entries require `title`. To keep metadata clean, `pnpm audit:content` checks for required and recommended fields (`title` and `description` for `blog`, `title` for `note`, `routeSlug`, `title`, and `description` for `project`, and `title` and `image` for `moment`).

## Special Syntax Rendering

### Fold

Use `:::fold` syntax to create collapsible content blocks, supporting default collapsed or expanded state:

```md
:::fold[Click to expand]
Hidden content can include paragraphs, lists, and code blocks.
:::

:::fold[Open by default]{open=true}
This fold starts open.
:::
```

### Blur Text

Use `||text||` syntax to create a blur effect -- readers need to hover over the text to reveal the hidden content.

### Strikethrough

Use `~~text~~` syntax to render strikethrough text in a muted style.

### GitHub Repo Card

A GitHub repository link on its own line in article content is automatically rendered as a card with icons.

### Video

Use the block-level `:video[title](url)` directive to embed a direct video URL, YouTube video, or Bilibili video:

```md
:video[](/videos/demo.mp4)

:video[Demo video](/videos/demo.mp4){poster="/figures/demo.webp"}

:video[YouTube demo](https://youtu.be/VIDEO_ID)

:video[Bilibili demo](https://www.bilibili.com/video/BV1xx411c7mD?p=3)
```

The title is optional and becomes the figure caption. `poster` is only supported for direct video URLs. The directive must occupy its own line; playback is loaded after the reader activates it, so articles without video interaction do not request media or embedded players.

## Article Images and Static Resources

Article body images should live alongside posts inside `src/content/`, not under `public/`:

- **Article images**: place source images in an `images/` subdirectory next to the post (for example `src/content/blog/my-topic/images/cover.png`) and reference them with a relative path such as `![Alt text](./images/cover.png)`. At build time, Astro and `sharp` automatically compress them into WebP assets with intrinsic dimensions injected into `dist/`. Avoid spaces and parentheses in image filenames (Chinese filenames are supported); `pnpm audit:assets` warns when source images exceed 2 MB.

Static files under `public/` are served as-is from the root path without build-time image compression:

- **Avatar**: place at `public/avatar.svg` or `public/avatar.webp`, reference as `/avatar.svg` or `/avatar.webp` in `src/config/site.ts`
- **Site icon**: place at `public/site-icon.svg`, reference as `/site-icon.svg` in `src/config/site.ts`
- **Friend link avatars**: place under `public/friend-avatars/` (or `public/figures/`), reference as `/friend-avatars/xxx.webp` in `src/config/links.ts`
- **Reward QR codes**: place under `public/reward/`, reference as `/reward/wechat.png` in `src/config/site.ts`
