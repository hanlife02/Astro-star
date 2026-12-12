---
order: 60
---

# Waline 接入

## 部署 waline

你可以参考[waline 部署](https://waline.js.org/guide/deploy/)

## 设置 Secrets

在 [部署流程第 5 步 - 设置 Actions secrets](./deploy#_5-设置-actions-secrets) 中，添加以下 Repository Secret：

| Secret              | 说明                                                       |
| ------------------- | ---------------------------------------------------------- |
| `WALINE_SERVER_URL` | Waline 部署的服务地址（也兼容 `PUBLIC_WALINE_SERVER_URL`） |

之后重新构建部署即可。
