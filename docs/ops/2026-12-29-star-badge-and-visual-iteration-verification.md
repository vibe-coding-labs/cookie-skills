# 星标徽标 + 视觉迭代 + 响应式无障碍：线上验收记录

日期：2026-12-29
线上地址：<https://vibe-coding-labs.github.io/cookie-skills/>
对应提交：`777cf8f`（徽标与 star 取数）→ `82f35d6`（文案精简）→ `37ebe32`（排版/间距/配色归整）→ `763a722`（触控目标/浅色对比度/锚点修正），一次 `git push` 触发 run [52479902495](https://github.com/vibe-coding-labs/cookie-skills/actions/runs/52479902495)，`build → pages-availability → deploy` 三个 job 全 success。

## 一、徽标与 star 数（冷/热缓存两次实测）

Playwright 打开线上页面，记录全部出站请求：

| 场景 | 离开 `vibe-coding-labs.github.io` 的请求 | 徽标 | star 显示 | localStorage |
| --- | --- | --- | --- | --- |
| 冷缓存（`localStorage` 空） | 仅 `https://api.github.com/repos/vibe-coding-labs/cookie-skills` | 存在，`href` 指向仓库 | `0`（当前真实 stargazers_count） | `read-cookies:github-stars:v1` = `{"stars":0,"fetchedAt":…}` |
| 热缓存（同 context 再开一页，1h 窗口内） | **无** | 存在 | `0` | 复用上次记录 |

同源文件只有 `index.html` + `assets/index-*.js` + `assets/index-*.css` 三个，无字体、无图床、无第三方脚本。接口失败时回退缓存值的行为由 `website/test/github-stars.test.ts`（10 个用例）覆盖，线上断网场景不单独复现。

## 二、可访问性与响应式（线上，展开全部折叠项后 171 个文本节点）

| 主题 | 宽度 | `scrollWidth == clientWidth` | 最低对比度 | 低于 4.5:1 的节点 | Segmented 轨道高度 |
| --- | --- | --- | --- | --- | --- |
| 深色 | 375 | 375 == 375 | 4.52:1 | 0 | 40px |
| 深色 | 1280 | 1280 == 1280 | 4.52:1 | 0 | 40px |
| 浅色 | 375 | 375 == 375 | 4.97:1 | 0 | 40px |
| 浅色 | 1280 | 1280 == 1280 | 4.97:1 | 0 | 40px |

线上 `--accent-dim` 深浅两套分别是 `#1d8f72` 与 `#0d7d64`，与 `763a722` 的修正一致（说明部署的确带上了这一版）。键盘焦点、reduced-motion、768 一档与锚点跳转的实测数据见 [设计文档的 T4 一节](../design/2026-12-29-website-visual-system.md)。

## 三、守卫与测试

- `npm run build`：typecheck + vite build + `check-external`（白名单只放行上述 GitHub 数据端点）。
- `npm test`（带 Chrome，`PLAYWRIGHT_MODULE` / `PLAYWRIGHT_CHROMIUM`）：**33 项全部执行，33 pass / 0 fail / 0 skip**；不含浏览器时 32 pass / 1 skip（`live-network.test.ts` 显式 skip）。

## 四、遗留

- star 数当前是真实的 `0`：仓库刚公开、还没有人 star。数字正确性靠 `test/github-stars.test.ts`，不靠肉眼。
- 线上没有做断网回退的端到端复现（浏览器层拦截 GitHub API 需要额外脚本），该路径由单测覆盖。
- 文档站内所有外链（GitHub 仓库、GitHub API 白名单端点）之外的第三方地址保持为零；`check:external` 会在每次构建时复核。
