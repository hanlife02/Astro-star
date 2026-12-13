---
order: 10
---

# 创作内容

## 目录位置

```text
src/content/
├── blog/
├── note/
├── project/
├── moment/
└── page/
```

`blog` 用于博文，`note` 用于手记，`project` 用于项目，`moment` 用于瞬间相册，`page` 用于固定页面（如 about、links）。

## 内容组织

`blog/`、`note/` 和 `project/` 下的目录仅用于组织源文件，不会生成分类页面或分类导航。`tags` 是唯一的内容分类和导航方式。

可选的 `type` 字段可以继续作为文章 frontmatter 中的展示元数据保留，但不会生成分类地址。

## 文章

支持`md`或`mdx`格式的文件

`blog` 和 `note` 推荐 frontmatter：

```md
---
routeSlug: 'deploy-astro-star'
title: 'Astro-star 部署记录'
description: '记录一次从构建到服务器上线的流程。'
createdAt: '2026-05-03 20:30'
updatedAt: '2026-05-03 20:30'
type: 'Building'
tags:
  - Astro
  - Building
---
```

| Variables   | 说明                                                               |
| ----------- | ------------------------------------------------------------------ |
| routeSlug   | 命名文章 URL 的末尾                                                |
| title       | 文章标题                                                           |
| description | 文章描述                                                           |
| createdAt   | 创建日期，不存在时会根据 git 自动生成，一般不需要设置              |
| updatedAt   | 更新日期，同理 createdAt ,一般不需要设置                           |
| type        | 可选的文章类别/展示元数据，仅保留在 frontmatter 中，不生成分类导航 |
| tags        | 可选的文章标签列表，是唯一的内容分类和导航方式                     |

`tags` 必须使用 YAML 列表。系统会去除首尾空格并按不区分大小写的方式去重，每个标签都会生成稳定地址，例如 `/blog/tag/astro/`。

## 项目页 frontmatter

```md
---
routeSlug: 'my-project'
title: 'My Project'
description: '项目简介'
createdAt: '2026-06-15 23:05:26'
projectUrl: 'https://github.com/your-name/my-project'
docUrl: 'https://example.com/docs'
published: true
tags:
  - Astro
  - Template
---
```

| 字段       | 说明                         |
| ---------- | ---------------------------- |
| projectUrl | 项目地址（仅项目页展示）     |
| docUrl     | 项目文档地址（仅项目页展示） |
| published  | 设为 `false` 时作为草稿隐藏  |
| tags       | 可选的项目标签列表           |

## 瞬间相册 frontmatter

用于 `src/content/moment/` 下的照片条目（本地原图在构建时会自动解析 EXIF 拍摄时间、设备机型、镜头、ISO、等效焦距、曝光补偿 EV、光圈、快门速度、GPS 经纬度海拔、分辨率像素、文件体积、格式与色彩空间；frontmatter 可补充或覆盖任意字段）：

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

| 字段                                          | 说明                                                                                                                    |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| title                                         | 照片标题（**必填**）                                                                                                    |
| image                                         | 同目录 `./images/...` 原图、站点根路径 `/...` 或 `http(s)://` 地址（**必填**）                                          |
| alt / caption                                 | 无障碍替代文本（省略回退为 `title`）与 Hover / 灯箱说明文字                                                             |
| takenAt                                       | 拍摄时间（支持 `YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm`），优先于 EXIF 与 Git 时间                                            |
| location / coordinates / latitude / longitude | 拍摄地点与 GPS 坐标（同时支持 `altitude` 海拔）                                                                         |
| device / camera / lens                        | 拍摄设备机型（如 `Apple iPhone 16 Pro`）与镜头规格                                                                      |
| iso / focalLength / ev / aperture / shutter   | Apple Photos 5 项曝光参数条（自动格式化为 `ISO`、`mm`、`ev`、`ƒ/`、`s`）                                                |
| megapixels / dimensions / format / fileSize   | 图像规格与 `colorSpace` 色彩空间（如 `48 MP`、`8064 × 6048`、`HEIF`、`Display P3`）                                     |
| livePhoto / hdr / raw / mode / album          | 拍摄模式与媒体徽章（`LIVE`、`HDR`、`RAW`/`ProRAW`、`Night Mode`、相册标签）                                             |
| featured / aspect / published                 | 精选星标相框、画幅比例覆盖（默认 `auto` 按原图比例瀑布流展示，或指定 `landscape`/`portrait`/`square`/`wide`）及草稿开关 |

## 固定页面 frontmatter

用于 `src/content/page/` 下的页面（如 `about.mdx`、`links.mdx`）：

```md
---
title: About Me
heading: About
description: This page introduces me and this site.
background: code-rain
tocTitle: 本页目录
---
```

- `page` 集合中的 `title` 为**必填字段**（非空字符串）。
- `heading`、`description`、`createdAt`、`updatedAt`、`background`、`tocTitle` 均为可选字段。
- `background` 可选值：`home`（首页雪花背景）、`code-rain`（代码雨背景）、`constellation`（星座连线背景）、`content`（文章纸张背景）、`moment`（感光慢门星轨背景）。

## 常用字段说明

| 字段        | 说明                                          |
| ----------- | --------------------------------------------- |
| routeSlug   | URL 短名，建议英文小写+连字符                 |
| title       | 标题                                          |
| description | 摘要，用于列表页和 SEO                        |
| createdAt   | 创建时间，省略时从 Git 记录或文件系统时间回退 |
| updatedAt   | 更新时间，省略时同样从 Git 记录回退           |
| type        | 可选的文章类别/展示元数据                     |
| projectUrl  | 项目地址（仅项目页展示）                      |
| docUrl      | 项目文档地址（仅项目页展示）                  |
| image       | 社交分享图/SEO 图                             |
| published   | 设为 `false` 时作为草稿隐藏                   |
| tags        | 可选的标签列表，用于文章和标签导航            |

在 Schema 校验层面，`blog`、`note` 和 `project` 的 frontmatter 字段均可省略（省略后会使用文件路径、文件名、正文内容或 Git 时间兜底），而 `moment` 集合必须提供 `title` 与 `image`，`page` 集合必须提供 `title`。为保持元数据规范，`pnpm audit:content` 会审计必填与推荐字段（`blog` 推荐 `title` 与 `description`；`note` 推荐 `title`；`project` 推荐 `routeSlug`、`title` 与 `description`；`moment` 校验 `title` 与 `image`）。

## 特殊语法渲染

### 折叠信息（Fold）

使用 `:::fold` 语法实现可折叠内容块，支持默认折叠或展开状态：

```md
:::fold[点击展开]
隐藏内容可以包含段落、列表和代码块。
:::

:::fold[默认展开]{open=true}
这个折叠默认是展开的。
:::
```

### 涂抹文字（Blur Text）

使用 `||text||` 语法实现悬停显示的模糊文字效果，读者需要将鼠标悬停才能查看隐藏内容。

### 横线划除

使用 `~~text~~` 语法实现删除线效果，渲染为静音样式的划除文字。

### GitHub 仓库卡片

在文章内容中单列一个 GitHub 仓库链接，会自动渲染为带图标的卡片形式。

### 视频

使用块级 `:video[标题](地址)` 指令插入直链视频、YouTube 视频或 Bilibili 视频：

```md
:video[](/videos/demo.mp4)

:video[演示视频](/videos/demo.mp4){poster="/figures/demo.webp"}

:video[YouTube 示例](https://youtu.be/VIDEO_ID)

:video[Bilibili 示例](https://www.bilibili.com/video/BV1xx411c7mD?p=3)
```

方括号中的标题可省略，存在时会渲染为视频说明。`poster` 仅支持直链视频。指令必须独占一行；视频在读者主动点击后才加载，因此没有播放操作的文章不会请求视频文件或嵌入播放器。

## 正文配图与静态资源

文章正文配图应跟随文章存放在 `src/content/` 内，不要放入 `public/`：

- **文章正文图片**：原图放在文章所在目录下的 `images/` 子目录中（例如 `src/content/blog/my-topic/images/cover.png`），正文中通过相对路径 `![图片说明](./images/cover.png)` 引用。构建时 Astro 会调用 `sharp` 自动压缩为 WebP 并注入宽高属性；图片文件名请避免空格和括号（支持中文），单张原图超过 2 MB 时 `pnpm audit:assets` 会给出提醒。

`public/` 下的静态资源会从根路径原样直出，不经过构建期图片压缩：

- **个人头像**：放在 `public/avatar.svg` 或 `public/avatar.webp`，在 `src/config/site.ts` 中写 `/avatar.svg` 或 `/avatar.webp`
- **站点图标**：放在 `public/site-icon.svg`，在 `src/config/site.ts` 中写 `/site-icon.svg`
- **友链头像**：放在 `public/friend-avatars/`（或 `public/figures/`），在 `src/config/links.ts` 中写 `/friend-avatars/xxx.webp`
- **赞赏二维码**：放在 `public/reward/`，在 `src/config/site.ts` 中写 `/reward/wechat.png`
