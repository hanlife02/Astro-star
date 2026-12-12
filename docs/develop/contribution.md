---
order: 10
---

# Custom Development & Contribution

The Development chapter documents how to customize and contribute to Astro-star. Before modifying the theme, first confirm whether your needs are better met through configuration, content, or source code.

## Pre-Development Assessment

| Goal                      | Preferred Location              |
| ------------------------- | ------------------------------- |
| Modify site information   | `src/config/`                   |
| Add or adjust articles    | `src/content/`                  |
| Adjust page structure     | `src/pages/` and `src/layouts/` |
| Extend display components | `src/components/`               |
| Modify visual styles      | `src/style/`                    |

Only move into component, layout, and style layers when configuration and content alone cannot meet your needs.

## Local Development Workflow

Environment requirements: **Node.js `>= 22`**, **pnpm `11.15.x`**, and **Astro `7.4.x` (`7.x`)**.

```bash
git clone https://github.com/hanlife02/Astro-star.git
cd Astro-star
pnpm install
pnpm dev
```

Verification commands:

- `pnpm check:types`: runs Astro and TypeScript type checking only.
- `pnpm check`: runs `check:types`, `format:check`, `build`, and content/asset/dependency audits.
- `pnpm verify`: runs `pnpm check` plus the full automated test suite.

Before opening a pull request, run:

```bash
pnpm verify
```

## Contribution Guidelines

- Keep changes focused; avoid hardcoding personal site content into shared components.
- When adding new pages or components, also verify mobile layout and dark mode.
- When changes involve configuration, deployment, or content format, update the documentation accordingly.
- Do not commit secrets, private keys, or real production environment credentials.

Astro-star is open-sourced under the [MIT License](https://github.com/hanlife02/Astro-star/blob/main/LICENSE).
