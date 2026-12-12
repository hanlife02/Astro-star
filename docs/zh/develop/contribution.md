---
order: 10
---

# 客制开发与贡献

开发章节用于记录 Astro-star 的客制开发方式和贡献约定。修改主题前，先确认需求更适合通过配置、内容还是源码实现。

## 开发前判断

| 目标           | 优先位置                       |
| -------------- | ------------------------------ |
| 修改站点信息   | `src/config/`                  |
| 新增或调整文章 | `src/content/`                 |
| 调整页面结构   | `src/pages/` 和 `src/layouts/` |
| 扩展展示组件   | `src/components/`              |
| 修改视觉样式   | `src/style/`                   |

只有配置和内容无法覆盖需求时，再进入组件、布局和样式层做开发。

## 本地开发流程

环境要求：**Node.js `>= 22`**、**pnpm `11.15.x`**、**Astro `7.4.x`（`7.x`）**。

```bash
git clone https://github.com/hanlife02/Astro-star.git
cd Astro-star
pnpm install
pnpm dev
```

常用校验命令分工：

- `pnpm check:types`：仅执行 Astro 与 TypeScript 类型检查。
- `pnpm check`：依次执行 `check:types`、`format:check`、`build` 以及内容/资源/依赖审计。
- `pnpm verify`：在 `pnpm check` 基础上运行全部自动化测试套件。

提交 PR 前建议运行：

```bash
pnpm verify
```

## 贡献原则

- 改动保持聚焦，避免把个人站点内容硬编码进通用组件。
- 新增页面或组件时，同时检查移动端布局和暗色模式。
- 涉及配置、部署或内容格式变化时，同步更新文档。
- 不提交密钥、私钥和真实生产环境凭据。

Astro-star 使用 [MIT License](https://github.com/hanlife02/Astro-star/blob/main/LICENSE) 开源。
