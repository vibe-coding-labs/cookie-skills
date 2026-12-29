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

### 线上地址

站点已上线：<https://vibe-coding-labs.github.io/cookie-skills/>（GitHub Pages，`build_type: workflow`，强制 HTTPS）。
每次推送到 `main` 且改动命中 `website/**` 或本工作流文件时自动重新部署；也可在 Actions 页面手动 `workflow_dispatch` 触发。

### 历史注记：私有仓库 + 免费套餐曾阻塞 Pages

2026-12-29 之前本仓库是**私有**的，而 GitHub Pages 对私有仓库需要 Pro / Team / Enterprise 套餐，于是：

- 用户令牌 `POST /repos/{repo}/pages` → `422 Your current plan does not support GitHub Pages for this repository.`
- 工作流里的 `GITHUB_TOKEN` 即使给了 `pages: write` 仍返回 `403 Resource not accessible by integration` —— 不是权限配置问题。

`pages-availability` 作业就是为这种情况写的：探测失败时把 HTTP 码、API 原文、仓库可见性写进 job summary 并明确失败，而不是假装部署成功。仓库转为公开后同一条流水线无需改动即通过（run [52440295144](https://github.com/vibe-coding-labs/cookie-skills/actions/runs/52440295144)，三个 job 全 success）。

如果将来仓库改回私有，三种解法仍适用：改回 Public、把 `dist` 发布到公开仓库、或升级套餐后重跑工作流。构建产物始终会作为 `website-dist` artifact 保留，可直接下载预览。
