---
order: 10
---

# 从零开始部署 Astro-star

手把手，小白也可以部署！

## 需要什么

- 一台服务器
- 一个备案的域名
- 一个 github 账号

## 环境准备

- Node.js `>= 22`
- pnpm `11.15.x`
- PM2

## 部署流程

### 方式一：手动部署

如果你不想使用 GitHub Actions，也可以手动部署到服务器。

**1. 克隆源码并安装依赖**

```bash
ssh username@host
git clone https://github.com/hanlife02/Astro-star.git
cd Astro-star
pnpm install
```

**2. 配置环境变量**

在项目根目录创建 `.env` 文件：

```bash
# Waline 评论服务地址
WALINE_SERVER_URL=https://comment.example.com

# GitHub 仓库卡片 API 使用的运行时 token（可选）
GH_TOKEN=github_pat_xxxxxxxxxxxxxxxxxxxx

# CodeTime token
CODETIME_TOKEN=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx

# Algolia 索引同步（仅 pnpm algolia:sync 时需要）
ALGOLIA_WRITE_API_KEY=xxxxxxxxxxxxxxxx
ALGOLIA_ADMIN_API_KEY=xxxxxxxxxxxxxxxx
```

**3. 构建与运行**

```bash
pnpm check:types
pnpm build
pm2 start ecosystem.config.cjs
pm2 save
```

默认端口为 `4321`，可通过环境变量修改：

```bash
PORT=3000 pm2 start ecosystem.config.cjs
pm2 save
```

常用运维命令：

```bash
pm2 status
pm2 logs Blog
pm2 restart Blog
pm2 stop Blog
```

本地开发预览可使用 `pnpm dev`，访问 `http://localhost:4321`。

### 方式二：GitHub Actions 自动部署（推荐）

### 1. fork repo

打开 [项目地址](https://github.com/hanlife02/Astro-star)并 fork repo

![fork](/figures/fork.png)

### 2. clone repo

将 fork 后的 repo clone 到本地

```shell
git clone [fork-repo]
# 例如 git clone https://github.com/hanlife02/Astro-star.git
# 将 hanlife02 替换成你的 github uername
```

### fork 后确认部署分支

`.github/workflows/deploy.yml` 已内置仓库识别逻辑，无需手动改写分支配置：

```yaml
if: >-
  (github.repository == 'hanlife02/Astro-star' && github.ref_name == 'Ethan') ||
  (github.repository != 'hanlife02/Astro-star' && github.ref_name == 'main')
```

普通 fork 仓库推送到 `main` 分支时会自动触发部署，无需手动修改 `.github/workflows/deploy.yml`；只有上游 `hanlife02/Astro-star` 仓库会从 `Ethan` 分支部署，以便将 `main` 保留为干净的主题模板。

### 3. 修改配置

关于修改配置，你可以参考[配置修改](./config.md)这一节内容

### 4. 修改文章内容

关于修改文章，你可以参考[创作内容](../creation/content.md)这一节内容

### 5. 设置 Actions secrets

在 GitHub 打开你 fork 的仓库（`Settings -> Secrets and variables -> Actions`）。注意 GitHub Actions 严格区分加密的 **Secrets**（`secrets.*`）与明文的 **Variables**（`vars.*`）：属于 Variables 的配置如果误填到 Secrets 中会被工作流忽略并回退为默认值。

![1](/figures/1.png)

![2](/figures/2.png)

![3](/figures/3.png)

#### 必填 Repository Secrets（`Actions -> Secrets`）

| Secret            | 说明                 |
| ----------------- | -------------------- |
| `SSH_HOST`        | 服务器公网 IP 或域名 |
| `SSH_PRIVATE_KEY` | 部署用 SSH 私钥      |

#### 可选 Repository Secrets（`Actions -> Secrets`）

| Secret                                  | 默认值 | 说明                                                                               |
| --------------------------------------- | ------ | ---------------------------------------------------------------------------------- |
| `WALINE_SERVER_URL`                     | 空     | Waline 评论服务地址（也兼容 `PUBLIC_WALINE_SERVER_URL`）                           |
| `GH_TOKEN`                              | 空     | 仓库卡片 API 运行时使用的只读 GitHub PAT，部署时写入服务器 `.env`                  |
| `CODETIME_TOKEN`                        | 空     | 首页预渲染与运行时 API 使用的 CodeTime 令牌，部署时写入服务器 `.env`               |
| `ALGOLIA_ADMIN_API_KEY`                 | 空     | `pnpm run algolia:sync` 使用的 Algolia 管理密钥                                    |
| `ALGOLIA_WRITE_API_KEY`                 | 空     | `pnpm run algolia:sync` 使用的 Algolia 写入密钥                                    |
| `SUBSCRIPTIONS_SMTP_PASSWORD`           | 空     | 邮件订阅的 SMTP 密码（需与 `SUBSCRIPTIONS_SMTP_USER` 成对配置）                    |
| `SUBSCRIPTIONS_TELEGRAM_BOT_TOKEN`      | 空     | 从 `@BotFather` 获取的 Telegram 订阅机器人 Token                                   |
| `SUBSCRIPTIONS_TELEGRAM_WEBHOOK_SECRET` | 空     | 用于校验 Telegram Webhook 请求来源的随机密钥字符串                                 |
| `MOMENT_ADMIN_SECRET`                   | 空     | 首次在 `/moment/#upload` 绑定 iPhone Face ID 通行密钥的管理员初始口令（至少 8 位） |
| `ACTIONS_PAT`                           | 空     | 上游维护者跨仓库触发文档部署或同步 `Ethan` 分支使用；普通 fork 无需配置            |

GitHub Actions 会自动提供仅限当前工作流使用的 `github.token`，无需在 Secrets 中手动创建。`GH_TOKEN` 应使用独立的只读 PAT，不要与具有仓库写权限的 `ACTIONS_PAT` 共用同一个令牌。

#### 可选 Repository Variables（`Actions -> Variables`）

以下配置项必须在 **Variables** 标签页（`Settings -> Secrets and variables -> Actions -> Variables`）中设置：

| Variable                              | 默认值                                | 说明                                                              |
| ------------------------------------- | ------------------------------------- | ----------------------------------------------------------------- |
| `SSH_USER`                            | `ubuntu`                              | 服务器 SSH 登录用户名                                             |
| `SSH_PORT`                            | `22`                                  | 服务器 SSH 端口                                                   |
| `DEPLOY_PATH`                         | `~/Astro-star`                        | 服务器上的部署目录                                                |
| `PM2_APP_NAME`                        | `Astro-star`                          | PM2 进程名称                                                      |
| `APP_PORT`                            | `4321`                                | Node 服务监听端口                                                 |
| `SUBSCRIPTIONS_BARK`                  | 空                                    | 设为 `true` 时启用 Bark 推送订阅通道                              |
| `SUBSCRIPTIONS_DB_PATH`               | `.subscriptions/subscriptions.sqlite` | 保存订阅偏好与推送记录的 SQLite 数据库文件路径                    |
| `SUBSCRIPTIONS_SMTP_HOST`             | 空                                    | 邮件订阅的 SMTP 服务器地址                                        |
| `SUBSCRIPTIONS_SMTP_PORT`             | `587`                                 | SMTP 服务器端口                                                   |
| `SUBSCRIPTIONS_SMTP_FROM`             | 空                                    | 订阅邮件发件人地址（例如 `Astro-star <mail@example.com>`）        |
| `SUBSCRIPTIONS_SMTP_USER`             | 空                                    | SMTP 登录用户名（需与 `SUBSCRIPTIONS_SMTP_PASSWORD` 成对配置）    |
| `SUBSCRIPTIONS_TELEGRAM_BOT_USERNAME` | 空                                    | Telegram 机器人用户名（不含 `@`，5--32 位字母、数字或下划线字符） |
| `MOMENT_DATA_DIR`                     | `.moments`                            | 保存瞬间相册通行密钥 SQLite 数据库与上传 WebP 图片的持久化目录    |

> 提示：如果只修改了 Secrets 或 Variables 而未改动代码，可在 GitHub **Actions** 页面手动触发一次 **Build & Deploy**（`Run workflow`），以跳过源码哈希缓存并将新配置下发到服务器。

### 6. 推送修改

将 3 和 4 中的修改提交，并推送到 github 远程 repo

```shell
git add .
git commit -m "first deploy"
git push
```

### 7. 检查是否部署成功

打开 action ，查看是否有顺利部署

![4](/figures/4.png)

如果正确部署，则你的服务器 4321 端口(或你设置的端口)已经成功运行上你的服务

如果你会的话，可以去服务器检查端口服务是否正常运行

### 8. 配置域名解析

这里以在阿里云注册的域名为例，将已经备案后的域名解析到对应的服务器，可以参考文档：

[阿里云文档](https://help.aliyun.com/zh/dws/getting-started/configure-domain-name-resolution)

![5](/figures/5.png)

### 9. 反向代理配置

关于反向代理配置，你可以参考[反向代理配置](./proxy.md)

## 可选：文章更新订阅配置（邮件 / Bark / Telegram）

Astro-star 内置文章更新订阅功能，支持邮件（SMTP）、Bark 与 Telegram 三种推送通道。你可以按需开启任意通道组合；未配置的通道会在前端自动隐藏，当三个通道均未配置时后台轮询进程不会启动。

1. **各通道所需配置**：
   - **邮件订阅**：配置 `SUBSCRIPTIONS_SMTP_HOST` 与 `SUBSCRIPTIONS_SMTP_FROM`（可选 `SUBSCRIPTIONS_SMTP_PORT`，默认 `587`；需要认证时同时配置 `SUBSCRIPTIONS_SMTP_USER` 与 `SUBSCRIPTIONS_SMTP_PASSWORD`）。
   - **Bark 订阅**：将 `SUBSCRIPTIONS_BARK` 设为 `true`。
   - **Telegram 订阅**：配置 `SUBSCRIPTIONS_TELEGRAM_BOT_USERNAME`、`SUBSCRIPTIONS_TELEGRAM_BOT_TOKEN` 与 `SUBSCRIPTIONS_TELEGRAM_WEBHOOK_SECRET`。
2. **配置方式**：
   - **GitHub Actions 部署**：按第 5 步表格，将非敏感的 `SUBSCRIPTIONS_*` 配置填入 **Repository Variables**，将 `SUBSCRIPTIONS_SMTP_PASSWORD`、`SUBSCRIPTIONS_TELEGRAM_BOT_TOKEN`、`SUBSCRIPTIONS_TELEGRAM_WEBHOOK_SECRET` 填入 **Repository Secrets**。部署工作流会在服务器生成权限为 `0600` 的 `.env.subscriptions.json`，并在重部署时保留 `.subscriptions/` SQLite 数据目录。
   - **手动部署**：在服务器项目根目录创建 `.env.subscriptions` 文件并写入上述 `SUBSCRIPTIONS_*` 键值对后启动 PM2（`subscriptions-env.mjs` 会自动加载 `.env.subscriptions`）。
3. **注册 Telegram Webhook**（启用 Telegram 订阅且配好 HTTPS 反向代理后，在服务器部署目录执行一次）：

```bash
cd ~/Astro-star
./register-telegram-webhook.mjs https://your-domain.com
```

该脚本会读取已部署的 `SUBSCRIPTIONS_TELEGRAM_BOT_TOKEN` 与 `SUBSCRIPTIONS_TELEGRAM_WEBHOOK_SECRET`，向 Telegram 注册 `https://your-domain.com/api/subscriptions/telegram` 回调地址。

## Congratulations!

你可以打开配置完反向代理的域名,此时正确显示你的博客主页，则恭喜你已经完成了全部的部署工作！

如果你需要接入 waline 或 algolia，可以参考 [Waline 接入](./waline.md) 和 [Algolia 接入](./algolia.md)
