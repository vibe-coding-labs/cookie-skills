# 导航栏、角落徽标与首屏特色主张的线上验收记录

日期：2026-12-29
提交：`1065726`（导航栏 + 角落徽标）、`c3d7e84`（首屏主张 + 三条可核对事实）
线上地址：<https://vibe-coding-labs.github.io/cookie-skills/>
部署 run：[52491804250](https://github.com/vibe-coding-labs/cookie-skills/actions/runs/52491804250)（`Build website` / `Check Pages availability` / `Deploy to GitHub Pages` 三 job 全 success）

## 背景

上一版把 GitHub 徽标放在首屏正文里、没有导航栏，用户反馈「布局错乱」。这一轮改成：

1. 站点有自己的 **sticky 导航栏**（品牌 + 5 个 section 锚点）；
2. GitHub 徽标进导航栏右端，**紧贴屏幕右上角**；
3. 首屏明确讲出产品特色：**合规地让大模型读不到 Cookie 明文**，并给三条可核对的出处。

## 本地实测（Playwright，`dist/` 由 `node:http` 只绑 `127.0.0.1` 伺服）

### 宽度与徽标几何

八档宽度（375 / 768 / 820 / 900 / 901 / 1024 / 1280 / 1440）实测 `scrollWidth == innerWidth`，无横向溢出。

| 宽度 | 导航位置 | 徽标右边缘距视口右边 | 徽标中心 / 导航中心 | 链接可见 | 菜单按钮 |
| --- | --- | --- | --- | --- | --- |
| 375 / 768 / 820 / 900 | sticky | 8px | 28 / 28（居中） | 否 | 显示 |
| 901 / 1024 / 1280 / 1440 | sticky | 8px | 28 / 28（居中） | 是 | 隐藏 |

> 修一处偏差：徽标最初测到的中心是 21px（比导航中心 28px 高 7px），原因是这条链接在 flex 行里按文字基线对齐。`.repo-badge.compact` 补 `align-self: center` + `min-height: 44px` 后三档都回到 28 / 28，`test/design.test.ts` 加了守卫。

### 锚点与窄屏菜单

- 五个桌面锚点逐条点击：`h2Top` = 182 / 183 / 183 / 183 / 183，均 ≥ 导航底边 56px → 标题完整可见（`scroll-margin-top: 72px`）。
- 375 宽：点击菜单按钮 `aria-expanded` 由 `false` → `true`，展开 5 条；菜单底边 151px < 标题顶边 206px → **推下正文而不是覆盖**；点菜单里的 `#compliance` 后 `aria-expanded` 回到 `false`，`h2Top` = 183 ≥ 导航底边 57px。
- 折叠断点取 **900px**（比需求的 768px 更宽）：901px 起五个链接 + 完整徽标才放得下。

### 首屏主张（四组合：1280×900 / 375×812 × 深/浅）

- `.hero-claim` 文本：「大模型的上下文里没有 Cookie 明文。请求带着 Cookie 出去，值只在工具进程里解密、注入、再脱敏。」
- 1280 档 box：top 327 / bottom 382；375 档 box：top 303 / bottom 385 —— 均完整落在视口内，左右未越界。
- 三条 `.hero-fact` 卡的出处文本实测为：`docs/security.md §2 · test/redact.test.ts`、`§3 · test/platform15.test.ts`、`§4 · test/platform17.test.ts、test/platform18.test.ts`（四个测试文件均已确认存在于 `read-cookies/test/`）。
- `scrollWidth == clientWidth`：1280/1280 与 375/375。

## 线上复验（run 52491804250 部署后）

| 断言 | 1280×900 | 375×812 |
| --- | --- | --- |
| 导航栏存在且 `position: sticky` | 是（高 56px） | 是（高 57px） |
| 徽标右边缘距视口右边 | 8px（≤16） | 8px（≤16） |
| 徽标中心 / 导航中心 | 28 / 28（居中） | 28 / 29（差 1px 来自 1px 底边框） |
| 首屏主张完整可见 | 是 | 是 |
| 三条特色事实 + 出处 | 是 | 是 |
| `scrollWidth == clientWidth` | 1280 / 1280 | 375 / 375 |
| 窄屏菜单 | — | 展开 `aria-expanded=true`、5 条、底边 151 < 标题顶边 206；点 `#compliance` 后回 `false`、`h2Top=184 ≥ 57` |

其余：

- 出站请求只有 <https://api.github.com/repos/vibe-coding-labs/cookie-skills> 一条（star 数），无 CDN / 字体 / 脚本。
- 文本对比度：175 个可见文本节点，深色最低 **4.52:1**、浅色最低 **4.97:1**，均 ≥ WCAG AA 4.5:1。
- 本地全量测试（带 `PLAYWRIGHT_MODULE` / `PLAYWRIGHT_CHROMIUM`）：**36 项全部执行，36 pass / 0 fail / 0 skipped**。

## 复验方式

```bash
cd website && npm run build && npm test                       # 无浏览器：35 pass / 1 skip（live-network）
PLAYWRIGHT_MODULE=/path/to/playwright/index.js \
PLAYWRIGHT_CHROMIUM=/path/to/chrome npm test                  # 全量：36/36
```

线上肉眼检查：打开 <https://vibe-coding-labs.github.io/cookie-skills/>，右上角应看到 GitHub 徽标与 star 数；把窗口拉窄到 900px 以下应出现菜单按钮，展开后正文被推下去而不是被盖住。
