# Agent Instructions

开发本项目时必须遵守分支工作流（`AGENTS.md` 与 `CLAUDE.md` 保持完全一致的协作规范）。仓库内的 `docs/` 是面向主题使用者的公开 VitePress 文档站；项目内部长期工程文档与设计记录维护在本地 Obsidian，不在仓库内新增其他内部文档目录。

核心规则：

- `main` 是主分支和模板分支；共享实现、组件、样式、脚本、公开文档（`docs/`）、依赖和通用模板能力都先在 `main` 修改。
- `Ethan` 是用户分支；默认只允许修改 `src/config/`、`src/content/` 以及 `.github/workflows/sync-main-to-ethan.yml` 保留的个人静态资源（`public/avatar.svg`、`public/avatar.webp`、`public/site-icon.svg`、`public/friend-avatars/`、`public/figures/`、`public/reward/`）。
- 修改任何分支前必须先从远端拉到最新。
- 模板改动按 `main -> Ethan` 方向合并；不要把 Ethan 的真实配置或内容合回 `main`。
- 如需在 `Ethan` 改动上述个人路径之外的文件，先把对应共享改动移到 `main`。
- 每次修复都必须同步递增 `package.json` 的版本号，默认递增补丁版本（patch），并与对应修复一起提交。

正文图片规则：

- 原图放文章所在目录下的 `images/` 子目录，正文用相对路径引用 `./images/xxx.png`。
- 构建时由 Astro 自动调用 `sharp` 转 WebP 并注入宽高，`dist/` 里只有压缩产物；`sharp` 是必需依赖，删掉会让带图构建直接失败。
- 不要把正文配图放进 `public/`，那里的文件原样直出、不经压缩。`public/friend-avatars/` 与 `public/figures/` 只放 `src/config/` 等配置引用的友链头像或固定静态资源。
- 图片文件名避免空格和括号；中文可用。原图超过 2MB 时 `pnpm audit:assets` 会列出来提醒。
