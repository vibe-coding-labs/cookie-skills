# 仓库公开与官网首个线上版本的验收记录

日期：2026-12-29 · 对应提交 `cf0e14e`（`main`）· 站点 <https://vibe-coding-labs.github.io/cookie-skills/>

这份记录只回答一件事：**仓库从私有改成公开、官网首次部署上线之后，远端到底是什么样**。
它替代此前「私有仓库 + 免费套餐导致 Pages 无法开启」的旧结论——那个结论现在不再适用，
历史原文仍保留在 [`website/README.md`](../../website/README.md) 的「历史注记」一节。

## 现状

| 项 | 值 |
| --- | --- |
| 仓库可见性 | public（2026-12-29 由私有改为公开） |
| Pages 构建源 | `build_type=workflow`（`.github/workflows/website.yml`） |
| 线上地址 | <https://vibe-coding-labs.github.io/cookie-skills/> |
| HTTPS | `https_enforced=true` |
| 首次上线部署 run | [`52441182922`](https://github.com/vibe-coding-labs/cookie-skills/actions/runs/52441182922)：`Build website` / `Check Pages availability` / `Deploy to GitHub Pages` 三个 job 全 success |
| 站点 `last-modified` | `Tue, 29 Dec 2026 03:29:01 GMT`（Apache-2.0 修正随本次部署生效） |

`Check Pages availability` 这个 job **保留**：它的作用是让「仓库又变回私有」时在 CI 里直接报错并给出三种解法，
而不是等 Pages 接口静默 422。仓库公开时它就是一个正常通行的一步。

## 远端与本地一致性

用 `gh api repos/.../contents/<path>?ref=main` 取远端 blob SHA，与本地 `git cat-file -p HEAD:<path>` 重算的 SHA 逐条比对。
比对基准 `cf0e14e`，**7/7 完全一致**：

| 文件 | blob SHA（前 10 位） |
| --- | --- |
| `README.md` | `23a29d8511` |
| `README.zh-CN.md` | `8884bf0d7a` |
| `website/README.md` | `aa3969b2d4` |
| `website/src/components/Hero.tsx` | `405b0e86a5` |
| `website/src/components/Footer.tsx` | `8609c8d6ac` |
| `read-cookies/sdk/conformance.mjs` | `0d7b6d7dc0` |
| `.github/workflows/ci.yml` | `6c1d4aa08b` |

## 线上渲染验收（Playwright / Chromium 1260，2026-12-29）

对本机不可见的环境（远程 SSH）而言，这一节是可复核的替代品：脚本断言 DOM 与样式，不靠截图。

| 检查项 | 结果 |
| --- | --- |
| HTTP 状态 | `200`，`content-type: text/html; charset=utf-8` |
| 外部资源请求 | **0** 条（`request` 事件里除本站与 `data:`/`blob:` 外无任何 URL；构建期 `scripts/check-external.mjs` 守卫之外的第二道实测） |
| 页面错误 | **0** 条（`pageerror` 为空） |
| 结构 | H1 1 个 + H2 4 个 + H3 9 个（一句话 / 老毛病 / 七条不变式 / 一次请求链路 / FAQ 边界），`section` 4 个，`#root` 3 个子节点 |
| 页脚 & 徽章 | 含 `Apache-2.0 License`，正文中 `MIT` 出现 **0** 次（旧「MIT」文案已随 `2778981` 修掉） |
| 375px 视口 | `scrollWidth = clientWidth = body.scrollWidth = 375`，无横向溢出 |
| 浅色 | `body` 背景 `rgb(246, 248, 250)`，前景 `rgb(16, 24, 32)`，卡片 `#fff` |
| 深色 | `body` 背景 `rgb(11, 15, 20)`，前景 `rgb(230, 237, 243)`，卡片 `rgb(17, 22, 29)` |

## CI 现状（同一时间的诚实记录）

| job | 平台 | 结论 |
| --- | --- | --- |
| `test-linux`（typecheck + 266 用例 + SDK lint + docs 新鲜度 + SDK conformance） | ubuntu-24.04 / Node 24.x | success |
| `node-floor`（typecheck + 同一套测试跑在最低版本） | ubuntu-24.04 / Node 22.18.0 | success |
| `verify-linux`（真实 daemon 下的 SDK 实测） | ubuntu-24.04 / Node 22.18.0 | success，`verify: 12 passed, 0 failed` |
| `verify-macos` | macos-14 | **dispatch-only**，push 时不触发 |

最新一次全绿：run [`52446589734`](https://github.com/vibe-coding-labs/cookie-skills/actions/runs/52446589734)（`7903791`），
`test-linux` / `node-floor` / `verify-linux` 三个 job success，`verify-macos` 按 `if: workflow_dispatch` 跳过，secret scan 同 commit success。

2026-12-29 这次调整把 `gates` / `verify` 两个常驻 macOS job 收成「Linux 跑全部不需要 macOS 的活 + macOS 改成手动
dispatch」：免费 org 的 2,000 分钟/月额度（macOS 按 10× 计费）在 12 月被此前的矩阵耗尽后，GitHub 会把每次运行的
macOS job 在 `started_at == completed_at` 的同一秒直接 cancelled，起不来的 job 仍然把整次 run 标红——常驻它只是
每次推一个红色，不提供任何信息。macOS 才有的钥匙串 / Safari 容器 / binarycookies 路径因此改为额度恢复后手动跑。

本地把 `verify` 跑到底（并让 `verify-linux` 在 CI 里真正去跑）暴露并修好了四个从未被任何环境覆盖的缺陷：

1. `sdk/verify.mjs` 里 `ksh` / `zsh` 用 `--version` 探针，`ksh -c 'exit 0'` 在 bash 下是 127 → `hasKsh()` 返回
   `false` 却被当成「工具链在」，`spawn ksh` 抛未捕获的 `ENOENT` 直接把 harness 打崩；改为 `command -v` 探存在性、
   给两个 `spawn` 都补 `error` 监听（缺二进制算该例失败而不是整轮死掉）。
2. `sdk/java/ReadCookiesClient.java:7` 写的是 `import java.io.URI;`（`URI` 在 `java.net`），任何一次真实编译都报
   「找不到符号」——`java (build+run)` 此前从未真正跑通过。
3. `c` build+run 用例没把 `READ_COOKIES_TOKEN` 传给命令行，C 客户端于是去找 `~/.read-cookies/token`，在 hermetic
   CI home 下必然 401。
4. `sdk/swift/ReadCookiesClient.swift` 只 `import Foundation`：Linux 的 swift-corelibs-foundation 把
   `URLRequest` / `URLSession` 拆到 `FoundationNetworking`，编译报 `cannot find 'URLRequest' in scope`；用
   `#if canImport(FoundationNetworking)` 补上，macOS 不受影响（该模块在 Darwin 上不存在）。

本机 `READ_COOKIES_HOME=/tmp/rc-verify-home npm run verify:sdk`：**12 passed / 0 failed / 3 skipped**
（`zsh`、`ksh`、`swift` 本机未装）；CI 的 `verify-linux`（装了 swift）同样 **12 passed / 0 failed**。

## 复核方法

```bash
# 远端与本地 blob 一致性
gh api repos/vibe-coding-labs/cookie-skills/contents/README.md?ref=main --jq .sha
git cat-file -p HEAD:README.md | git hash-object --stdin

# 站点存活与部署历史
curl -sI https://vibe-coding-labs.github.io/cookie-skills/
gh api repos/vibe-coding-labs/cookie-skills/pages --jq '{html_url,build_type,https_enforced}'
gh api 'repos/vibe-coding-labs/cookie-skills/actions/runs?per_page=5' --jq '.workflow_runs[]|"\(.name) \(.head_sha[0:7]) \(.conclusion)"'

# 本地跑一遍真实 SDK 实测（任何一类 runner 都能跑，缺工具链的语言记 skip）
cd read-cookies && READ_COOKIES_HOME=/tmp/rc-verify-home npm run verify:sdk
```
