---
order: 60
---

# Waline Integration

## Deploy Waline

You can refer to the [Waline Deployment Guide](https://waline.js.org/guide/deploy/).

## Set Up Secrets

In [Deployment Process Step 5 -- Set Up Actions Secrets](./deploy#_5-set-up-actions-secrets), add the following Repository Secret:

| Secret              | Description                                               |
| ------------------- | --------------------------------------------------------- |
| `WALINE_SERVER_URL` | Waline server URL (`PUBLIC_WALINE_SERVER_URL` also works) |

Then trigger a rebuild and deployment.
