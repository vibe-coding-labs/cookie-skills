# cookie-skills 官网 / website

cookie-skills 的产品官网：它是什么、解决哪些问题，以及数据合规如何落地（七条不变式逐条对应 [`read-cookies/docs/security.md`](../read-cookies/docs/security.md)）。

TypeScript + React 19 + Ant Design 6，Vite 构建，**完全自包含**：无 CDN、无 web font、无任何外部请求。

## 开发

```bash
cd website
npm ci
npm run dev        # Vite dev server
```

## 构建与自检

```bash
npm run build      # = typecheck → vite build → check:external
npm run typecheck  # tsc --noEmit
npm run preview    # 本地预览 dist/
```

`npm run build` 的最后一步是 `scripts/check-external.mjs`：扫描 `dist/` 里每个文件，发现任何**远程地址的资源引用**（`<script src>`、`<link href>`、CSS `@import` / `url()`、`<img>`、以及 JS 里指向绝对 URL 的 `fetch` / `XHR.open` / `importScripts`）就失败退出。普通超链接（`<a href>`）和 XML 命名空间 URI 不算资源加载，不拦。

## 部署

由 [`.github/workflows/website.yml`](../.github/workflows/website.yml) 负责：

1. **build** —— `npm ci` + `npm run build`，产物上传为 `website-dist` artifact，job summary 记录各文件大小；
2. **pages-availability** —— 先 `GET /repos/{repo}/pages`，再 `POST` 创建（`build_type: "workflow"`）；失败时把 HTTP 码、API 原文、仓库可见性写进 job summary，并给出三种解法，然后该 job 失败（不假装部署成功）；
3. **deploy** —— 只有 `pages-availability` 判定可用时才跑：configure-pages → upload-pages-artifact → deploy-pages，`environment: github-pages`。

### 私有仓库 + 免费套餐的限制

GitHub Pages 对**私有**仓库需要 Pro / Enterprise 套餐。本仓库（`vibe-coding-labs/cookie-skills`）是私有且 org 为免费套餐，所以：

- 用用户令牌 `POST /repos/{repo}/pages` → `422 Your current plan does not support GitHub Pages for this repository.`
- 工作流里的 `GITHUB_TOKEN` 即使给了 `pages: write` 仍然 `403 Resource not accessible by integration` —— 这不是权限配置问题。

要让 <https://vibe-coding-labs.github.io/cookie-skills/> 真正上线，三选一：

1. 把仓库改为 Public；
2. 把 `website/dist` 发布到一个公开仓库（同 org 的 `vibe-speak-website` 用同一套三件套可正常部署）；
3. 升级套餐后重跑工作流。

在此之前，构建产物仍可从 Actions 运行的 `website-dist` artifact 下载预览。
