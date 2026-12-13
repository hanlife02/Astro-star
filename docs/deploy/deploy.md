---
order: 10
---

# Deploy Astro-star from Scratch

Step-by-step guide -- even beginners can deploy!

## What You Need

- A server
- A registered domain name
- A GitHub account

## Environment Preparation

- Node.js `>= 22`
- pnpm `11.15.x`
- PM2

## Deployment Process

### Option 1: Manual Deployment

If you prefer not to use GitHub Actions, you can deploy manually to your server.

**1. Clone the source and install dependencies**

```bash
ssh username@host
git clone https://github.com/hanlife02/Astro-star.git
cd Astro-star
pnpm install
```

**2. Configure environment variables**

Create a `.env` file in the project root:

```bash
# Waline comment server URL
WALINE_SERVER_URL=https://comment.example.com

# Runtime token for the GitHub repository card API (optional)
GH_TOKEN=github_pat_xxxxxxxxxxxxxxxxxxxx

# CodeTime token
CODETIME_TOKEN=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx

# Algolia index sync (only needed for pnpm algolia:sync)
ALGOLIA_WRITE_API_KEY=xxxxxxxxxxxxxxxx
ALGOLIA_ADMIN_API_KEY=xxxxxxxxxxxxxxxx
```

**3. Build and run**

```bash
pnpm check:types
pnpm build
pm2 start ecosystem.config.cjs
pm2 save
```

The default port is `4321`. Change it via an environment variable:

```bash
PORT=3000 pm2 start ecosystem.config.cjs
pm2 save
```

Common operations:

```bash
pm2 status
pm2 logs Blog
pm2 restart Blog
pm2 stop Blog
```

For local development, use `pnpm dev` and visit `http://localhost:4321`.

### Option 2: GitHub Actions Auto Deployment (Recommended)

### 1. Fork the Repo

Open the [project page](https://github.com/hanlife02/Astro-star) and fork the repo.

![fork](/figures/fork.png)

### 2. Clone the Repo

Clone the forked repo to your local machine.

```shell
git clone [fork-repo]
# e.g. git clone https://github.com/hanlife02/Astro-star.git
# Replace hanlife02 with your GitHub username
```

### Confirm the Deployment Branch After Forking

`.github/workflows/deploy.yml` already distinguishes forked repositories automatically:

```yaml
if: >-
  (github.repository == 'hanlife02/Astro-star' && github.ref_name == 'Ethan') ||
  (github.repository != 'hanlife02/Astro-star' && github.ref_name == 'main')
```

For any forked repository, pushes to `main` deploy automatically without editing `.github/workflows/deploy.yml`. Only the upstream `hanlife02/Astro-star` repository deploys from `Ethan` so `main` stays a clean reusable template.

### 3. Modify Configuration

For modifying configuration, refer to [Configuration Modification](./config.md).

### 4. Modify Content

For modifying articles, refer to [Creating Content](../creation/content.md).

### 5. Set Up Actions Secrets

Open your forked repo on GitHub (`Settings -> Secrets and variables -> Actions`). Note that GitHub Actions separates encrypted **Secrets** (`secrets.*`) from plain-text **Variables** (`vars.*`): putting a Variable under Secrets will cause the workflow to fall back to its default value instead of reading your setting.

![1](/figures/1.png)

![2](/figures/2.png)

![3](/figures/3.png)

#### Required Repository Secrets (`Actions -> Secrets`)

| Secret            | Description                    |
| ----------------- | ------------------------------ |
| `SSH_HOST`        | Server public IP or domain     |
| `SSH_PRIVATE_KEY` | SSH private key for deployment |

#### Optional Repository Secrets (`Actions -> Secrets`)

| Secret                                  | Default | Description                                                                                                       |
| --------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `WALINE_SERVER_URL`                     | empty   | Waline comment server URL (`PUBLIC_WALINE_SERVER_URL` is also supported)                                          |
| `GH_TOKEN`                              | empty   | Read-only GitHub PAT used by the repository card API at runtime and written to server `.env`                      |
| `CODETIME_TOKEN`                        | empty   | CodeTime token used during homepage prerendering and written to server `.env`                                     |
| `ALGOLIA_ADMIN_API_KEY`                 | empty   | Algolia admin API key used by `pnpm run algolia:sync`                                                             |
| `ALGOLIA_WRITE_API_KEY`                 | empty   | Algolia write API key used by `pnpm run algolia:sync`                                                             |
| `SUBSCRIPTIONS_SMTP_PASSWORD`           | empty   | SMTP password for email subscriptions (must be paired with `SUBSCRIPTIONS_SMTP_USER`)                             |
| `SUBSCRIPTIONS_TELEGRAM_BOT_TOKEN`      | empty   | Telegram Bot token from `@BotFather` for Telegram subscriptions                                                   |
| `SUBSCRIPTIONS_TELEGRAM_WEBHOOK_SECRET` | empty   | Random secret token used to verify incoming Telegram webhook requests                                             |
| `MOMENT_ADMIN_SECRET`                   | empty   | Initial setup secret (min 8 chars) used once to bind your iPhone Face ID / WebAuthn Passkey for `/moment/#upload` |
| `ACTIONS_PAT`                           | empty   | Upstream maintainer PAT for cross-repo docs dispatch and `main -> Ethan` sync; normal forks do not use it         |

GitHub Actions automatically provides the `github.token` context for the current workflow, so do not create it as a repository secret. Use a separate read-only PAT for `GH_TOKEN`, and never reuse a write-capable `ACTIONS_PAT` in the server runtime.

#### Optional Repository Variables (`Actions -> Variables`)

Configure these under the **Variables** tab (`Settings -> Secrets and variables -> Actions -> Variables`):

| Variable                              | Default                               | Description                                                                      |
| ------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------- |
| `SSH_USER`                            | `ubuntu`                              | SSH login username                                                               |
| `SSH_PORT`                            | `22`                                  | SSH port                                                                         |
| `DEPLOY_PATH`                         | `~/Astro-star`                        | Target deployment directory on the server                                        |
| `PM2_APP_NAME`                        | `Astro-star`                          | PM2 application process name                                                     |
| `APP_PORT`                            | `4321`                                | Node server listening port                                                       |
| `SUBSCRIPTIONS_BARK`                  | empty                                 | Set to `true` to enable the Bark push subscription channel                       |
| `SUBSCRIPTIONS_DB_PATH`               | `.subscriptions/subscriptions.sqlite` | SQLite database file path storing subscriber preferences and delivery records    |
| `SUBSCRIPTIONS_SMTP_HOST`             | empty                                 | SMTP server hostname for email subscriptions                                     |
| `SUBSCRIPTIONS_SMTP_PORT`             | `587`                                 | SMTP server port                                                                 |
| `SUBSCRIPTIONS_SMTP_FROM`             | empty                                 | Sender address for subscription emails (e.g. `Astro-star <mail@example.com>`)    |
| `SUBSCRIPTIONS_SMTP_USER`             | empty                                 | SMTP login username (paired with `SUBSCRIPTIONS_SMTP_PASSWORD`)                  |
| `SUBSCRIPTIONS_TELEGRAM_BOT_USERNAME` | empty                                 | Telegram Bot username without `@` (5--32 alphanumeric/underscore characters)     |
| `MOMENT_DATA_DIR`                     | `.moments`                            | Persistent directory storing Moment Passkey SQLite data and uploaded WebP photos |

> Tip: If you update Secrets or Variables without changing source files, open the **Actions** tab and trigger **Build & Deploy** manually (`Run workflow`) so the source-hash cache is bypassed and the new settings are synced to the server.

### 6. Push Changes

Commit the changes from steps 3 and 4, then push to your GitHub remote repo.

```shell
git add .
git commit -m "first deploy"
git push
```

### 7. Check Deployment Status

Open the Actions tab to see if the deployment succeeded.

![4](/figures/4.png)

If deployed successfully, your service is now running on port 4321 (or your custom port) on your server.

If you know how, you can check on the server whether the port service is running correctly.

### 8. Configure Domain Name Resolution

Here we use a domain registered on Alibaba Cloud as an example. Point your registered domain to your server. You can refer to the documentation:

[Alibaba Cloud Docs](https://help.aliyun.com/zh/dws/getting-started/configure-domain-name-resolution)

![5](/figures/5.png)

### 9. Reverse Proxy Configuration

For reverse proxy configuration, refer to [Reverse Proxy Configuration](./proxy.md).

## Optional: Subscriptions (Email / Bark / Telegram)

Astro-star includes a built-in article update subscription service supporting Email, Bark, and Telegram channels. You can enable any subset of channels; unconfigured channels stay hidden automatically, and when none are enabled the background dispatch worker is not started.

1. **Channel requirements**:
   - **Email**: configure `SUBSCRIPTIONS_SMTP_HOST` and `SUBSCRIPTIONS_SMTP_FROM` (plus optional `SUBSCRIPTIONS_SMTP_PORT`, default `587`, and paired `SUBSCRIPTIONS_SMTP_USER` + `SUBSCRIPTIONS_SMTP_PASSWORD` when SMTP authentication is required).
   - **Bark**: set `SUBSCRIPTIONS_BARK=true`.
   - **Telegram**: configure `SUBSCRIPTIONS_TELEGRAM_BOT_USERNAME`, `SUBSCRIPTIONS_TELEGRAM_BOT_TOKEN`, and `SUBSCRIPTIONS_TELEGRAM_WEBHOOK_SECRET`.
2. **Where to configure**:
   - **GitHub Actions deployment**: add the non-sensitive `SUBSCRIPTIONS_*` settings under **Repository Variables** and the 3 credentials (`SUBSCRIPTIONS_SMTP_PASSWORD`, `SUBSCRIPTIONS_TELEGRAM_BOT_TOKEN`, `SUBSCRIPTIONS_TELEGRAM_WEBHOOK_SECRET`) under **Repository Secrets** as listed in Step 5. During deployment, the workflow writes `.env.subscriptions.json` (`chmod 600`) on the server and preserves the `.subscriptions/` SQLite directory across releases.
   - **Manual deployment**: create a `.env.subscriptions` file in the server project root containing your `SUBSCRIPTIONS_*` key-value pairs before starting PM2 (`subscriptions-env.mjs` loads `.env.subscriptions` automatically).
3. **Register the Telegram Webhook** (required once after HTTPS reverse proxy is live if Telegram subscriptions are enabled):

```bash
cd ~/Astro-star
./register-telegram-webhook.mjs https://your-domain.com
```

This registers `https://your-domain.com/api/subscriptions/telegram` with Telegram using `SUBSCRIPTIONS_TELEGRAM_BOT_TOKEN` and `SUBSCRIPTIONS_TELEGRAM_WEBHOOK_SECRET`.

## Congratulations!

Open your domain with the reverse proxy configured. If your blog homepage displays correctly, congratulations -- you have completed the entire deployment!

If you need to integrate Waline or Algolia, refer to [Waline Integration](./waline.md) and [Algolia Integration](./algolia.md).
