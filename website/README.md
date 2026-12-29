# cookie-skills 官网 / website

cookie-skills 的产品官网：它是什么、解决哪些问题，以及数据合规如何落地（七条不变式逐条对应 [`read-cookies/docs/security.md`](../read-cookies/docs/security.md)）。

TypeScript + React 19 + Ant Design 6，Vite 构建。**不引用任何外部资源**：无 CDN、无 web font、无第三方脚本，`dist/` 里没有一条远程 `<script>`/`<link>`/`url()`。页面上唯一一个出站请求是 hero 星标数对 GitHub API 的数据 GET（见下节），结果本地缓存 1 小时。

## 星标徽标与 star 数

hero 里的仓库徽标链接到 <https://github.com/vibe-coding-labs/cookie-skills>，旁边显示实时 star 数：

- 取数：`GET https://api.github.com/repos/vibe-coding-labs/cookie-skills` → `stargazers_count`；
- 缓存：`localStorage` key `read-cookies:github-stars:v1`，**TTL 60 分钟**，窗口内刷新页面不发请求；
- 失败回退：接口失败/断网时显示上次缓存值；从未成功过则退到 `0` 并保留链接（徽标本身始终可点）。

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
npm run preview    # 本地预览 dist/（只绑 127.0.0.1）
npm test           # node --test，直接跑 test/*.test.ts
```

`npm run build` 的最后一步是 `scripts/check-external.mjs`：扫描 `dist/` 里每个文件，发现任何**远程地址的资源引用**（`<script src>`、`<link href>`、CSS `@import` / `url()`、`<img>`、以及 JS 里指向绝对 URL 的 `fetch` / `XHR.open` / `importScripts`）就失败退出。普通超链接（`<a href>`）和 XML 命名空间 URI 不算资源加载，不拦。

唯一放行的数据端点是 `https://api.github.com/repos/vibe-coding-labs/cookie-skills`（hero 的 star 数取自它的 `stargazers_count`）。守卫的逻辑是**白名单而非黑名单**：只有这个精确路径允许出现在 `fetch` 里，且必须带 `Accept: application/vnd.github+json` 之类的数据请求形态；其它任何 `api.github.com`、以及同一域名的其它路径仍然失败。这条规则由 `test/check-external.test.ts` 覆盖。

## 测试

```bash
cd website && npm test
```

五类断言：

| 文件 | 覆盖 |
| --- | --- |
| `test/content.test.ts` | 文案规则：首屏/section 正文 ≤2 句、七条不变式每条一句结论 + 出处 `docs/security.md §N` + 测试文件、FAQ ≤5 条 |
| `test/design.test.ts` | 设计守卫：字号 ≥12px、字重只用 400/500/600、间距落在 4 的倍数、无手写阴影、动效只动 transform/opacity/颜色且时长取 100/150/200/300ms、reduced-motion、无全大写宽字距、segmented 触控尺寸、`.section` 带 `scroll-margin-top` |
| `test/github-stars.test.ts` | star 取数的命中 / 过期 / 失败回退三条路径，localStorage key `read-cookies:github-stars:v1`，TTL 1 小时 |
| `test/check-external.test.ts` | 守卫的正负样本：放行 GitHub 数据端点、拦截其它远端 |
| `test/live-network.test.ts` | 起 `node:http`（**只绑 `127.0.0.1`**）伺服 `dist/`，用 Playwright 打开页面，断言构建产物只请求自己与 GitHub API、二次访问命中缓存不再请求 |

`live-network.test.ts` 需要 Playwright 与一个 Chromium，两者都不是本仓库依赖。找不到时它 **skip**（不是静默 pass），并提示设置：

```bash
PLAYWRIGHT_MODULE=/path/to/playwright/index.js \
PLAYWRIGHT_CHROMIUM=/path/to/chrome \
npm test
```

CI 只跑 `npm run build`（typecheck + 构件 + 零外链守卫），不装浏览器；`live-network` 在本地全绿时是 33 项测试全部执行。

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
