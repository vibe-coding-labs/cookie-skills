<div align="center">

# cookie-skills

**面向 AI Agent 的浏览器登录态复用技能 —— Cookie 只在本地工具进程内解密注入，永不经过 Agent**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/Node-%E2%89%A5%2022.18-339933.svg)
![Dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg)
![SDK](https://img.shields.io/badge/SDK-100%20languages-orange.svg)
![Platform](https://img.shields.io/badge/platform-macOS-lightgrey.svg)

[English](README.md) · **简体中文**

</div>

让 Agent 用这台 Mac 上各浏览器**已保存的登录态**直接发 HTTP 请求：Cookie 只在工具进程内解密并按域名作用域注入，**Agent 只拿到响应**——默认接触不到任何 Cookie 名/值，也不落日志、不经手明文。仅当用户明确要求时，才保留显式导出 Cookie 值的能力。

📣 **产品官网：** [https://vibe-coding-labs.github.io/cookie-skills/](https://vibe-coding-labs.github.io/cookie-skills/) —— 它是什么、解决哪些问题，以及构成数据合规叙事的七条不变式（每条都能追溯到 [docs/security.md](read-cookies/docs/security.md)）。站点由 [`.github/workflows/website.yml`](.github/workflows/website.yml) 在每次推送到 `main` 且改动涉及 `website/` 时自动重新部署。

## 安装

**Claude Code（插件市场）：**

```
/plugin marketplace add vibe-coding-labs/cookie-skills
/plugin install read-cookies@cookie-skills
```

或在终端执行：

```bash
claude plugin marketplace add vibe-coding-labs/cookie-skills
claude plugin install read-cookies@cookie-skills
```

安装后 `read-cookies` 技能即在 Claude Code 中可用（命名空间形式 `/read-cookies:read-cookies`），Agent 直接获得本地 CLI 的使用说明，无需手工粘贴文档。

**手动安装（任意 Agent）：** 克隆本仓库，直接调用零依赖 CLI——除 Node ≥ 22.18 外无需安装任何东西：

```bash
git clone https://github.com/vibe-coding-labs/cookie-skills.git
cd cookie-skills/read-cookies
node src/cli.ts send --url https://api.github.com/user
```

## 目录

- [官网](#官网)
- [特性一览](#特性一览)
- [快速上手](#快速上手)
- [Cookie 不经过 Agent：安全模型](#cookie-不经过-agent安全模型)
- [凭证治理（平台能力）](#凭证治理平台能力)
- [文档导航](#文档导航)
- [实现原理](#实现原理)
- [开发](#开发)
- [凭据扫描](#凭据扫描)
- [License](#license)

## 官网

官网源码在 [`website/`](website)：Vite + React 19 + Ant Design 6，TypeScript strict，完全自包含（无 CDN、无 web font、任何外部请求都没有；`npm run build` 的最后一步会扫描构建产物，发现任何远端引用就失败）。发布地址 <https://vibe-coding-labs.github.io/cookie-skills/>。

**私有**仓库使用 GitHub Pages 需要 Pro/Enterprise 套餐，因此工作流在部署前先探测 Pages API：不可用时该作业带 API 原文失败，并把构建产物保留为 `website-dist` artifact，而不是假装部署成功。本仓库现已公开，探测直接通过、部署正常执行；若将来改回私有，同样三选一：把仓库改为公开、把 `website/dist` 发布到一个公开仓库、或升级套餐后重跑工作流。

```bash
cd website
npm ci
npm run dev      # 本机 127.0.0.1 预览
npm run build    # typecheck + vite build + 零外链守卫
```

## 特性一览

| | |
|---|---|
| **浏览器覆盖** | Chromium 系 11 种（Chrome / Chrome Beta / Edge / Brave / Chromium / Arc / Opera / OperaGX / Vivaldi / Yandex / CocCoc，钥匙串解密）+ Firefox（明文）+ Safari（binarycookies 解析），共 13 种 |
| **零运行时依赖** | 仅用 Node ≥ 22.18 内置能力（`node:sqlite` / `node:crypto` / `node:http`），`node src/cli.ts` 直接运行，无需 `npm install` |
| **100 语言 SDK** | `sdk/` 下 59 种原生 HTTP + 41 种 curl 兜底，全部只用各语言标准库，零依赖接入常驻 API；其中 8 种已在本机对真实 daemon 实测 |
| **两种形态** | `send` 一次性代理请求；`serve` 常驻本地 HTTP API（任意语言经 HTTP 调用），另有 MCP server 供 MCP 原生 Agent 免写代码 |
| **凭证治理平台** | 域名策略、作用域 token、审计日志、会话检查、localStorage 凭证注入、加密便携凭证库、会话保活 |
| **本地隔离** | daemon 只监听 127.0.0.1，访问凭证（Bearer token）落盘 `~/.read-cookies/token`（0600） |

## 快速上手

```bash
cd read-cookies

# 方式一：一次性代理 —— Agent 传 URL，Cookie 在工具内注入，只返回响应
node src/cli.ts send --url https://api.github.com/user

# 方式二：常驻本地 API —— 任意语言通过 HTTP 调用（100 语言 SDK 在 sdk/）
node src/cli.ts serve &
python3 sdk/python/read_cookies_client.py request --url https://api.github.com/user

# 方式三：MCP 原生 Agent —— 免写代码，直接暴露三个工具
node src/cli.ts mcp

# 辅助：探测 / 计数（不解密、不触发钥匙串）
node src/cli.ts list
node src/cli.ts cookies --browser chrome --domain github.com --count

# 显式导出值（仅在用户明确要求时；值默认脱敏，--reveal 才输出明文，
# 且在终端里会要求用户键入 yes —— 非交互会话一律拒绝，除非显式 --yes）
node src/cli.ts cookies --browser chrome --domain github.com --format header --reveal
```

## Cookie 不经过 Agent：安全模型

```
Agent ──(URL/方法/请求体)──▶ read-cookies ──(注入 Cookie)──▶ 目标网站
Agent ◀──(只有响应)─────────   ◀──────────────────────┘
```

- **域名作用域注入**：只注入与目标 URL 域名后缀匹配的 Cookie（host-only 不发子域、secure 不发 http）；重定向逐跳重新匹配，跨域丢弃 `authorization`；
- **响应剥离**：上游 `Set-Cookie` 被丢弃（只报数量），所有端点不返回 Cookie 名/值；
- **回显脱敏（默认开启，调用方决定）**：本请求注入过的每个值都在进程内登记，响应返回 Agent 前做字面值扫描——响应体（含 base64 三种字节对齐）、响应头、重定向 Location、最终 URL 全覆盖，命中替换为 `[REDACTED:cookie-value]` / `[REDACTED:credential]` 并计数进审计。流程确实需要原样字节时，调用方传 `scrubSecrets:false`（或 `send --no-scrub`）拿字节级原样响应——关闭行为写审计（`scrub=off`），域名作用域注入不受影响。组织可以用 `policy scrub-required on` 把这条通道整体关死：此后该退出在**每一个入口**都被拒绝（daemon 403、CLI exit 2、MCP 工具报错），三处共用同一句拒绝文案，拒绝写 `policy_deny` 审计；
- **导出默认脱敏**：`cookies` 命令默认显示 `redacted(len=N)`，用户显式传 `--reveal` 才输出明文——而揭示本身是需要确认的动作：终端里要先键入 `yes`，非交互会话（Agent shell、CI）直接拒绝（Agent 无法自问自答批准），每次揭示都向 stderr 告警并写入审计；
- **所有入口同一把锁**：daemon、本地 CLI（`send`/`check`）、MCP stdio 三个入口都走同一策略——deny 规则、lockdown（`adminCanProxy=false`）、token 的 Cookie 上限/名单与审计事件，Agent 无法挑一个更弱的入口绕过；`saveTo`/`--output` 落盘写的是脱敏后的响应（要原始字节必须显式、且被审计的 `--no-scrub`）；
- **本地隔离**：daemon 只监听 127.0.0.1，Bearer token 自动生成于 `~/.read-cookies/token`（0600）。

完整威胁模型（保证什么 / 不保证什么）见 [read-cookies/docs/security.md](read-cookies/docs/security.md)。

**使用边界**：

- Cookie 等同登录凭据：只在你拥有/获得明确授权的机器上使用，遵守当地法律；显式导出值时不要写入日志或对外传输（值默认脱敏；`--reveal` 需用户本人在终端键入 yes 确认）。
- Chromium Cookie 的解密密钥存于 macOS 钥匙串，首次读取会弹系统授权框，需用户本人确认；拒绝则只输出元数据。
- Safari 数据受 macOS TCC 保护，需给宿主终端授予「完全磁盘访问权限」。

## 凭证治理（平台能力）

- **域名策略**：`policy` 子命令管理 deny/allow、**host+path 路由**（`policy route add <pattern> <allow|deny> --paths "/api/*"`）与**作用域 token**（sha256 入库、明文只显示一次），支持过期、请求预算、限速、路径白名单（`--paths`）、即时轮换与 `policy validate` 校验——不同 Agent 可拿不同域名/路径权限；policy.json 支持热重载，无需重启 daemon
- **防篡改审计日志**：JSONL 落盘（token 指纹、域名、计数、脱敏数、请求 id），query 强制剥除，5MB 轮转；全记录 sha256 哈希链，`audit verify` 精确定位篡改；**签名锚点 + 外部见证**补上「整份日志重算」这一缺口：`audit anchor sign` 用 workspace 内的 HMAC key（0600，只打印 12-hex 指纹）给链头/签名位哈希/记录数签名，`audit anchor export` 导出只含这三项事实、不含任何审计记录的 witness，`audit verify` 现在是组合判定 `ok = chain.ok && anchor.ok`，状态具体到 `count-short`/`head-mismatch`/`tail-mismatch`/`sig-mismatch`/`key-missing`/`key-replaced`/`anchor-corrupt`；支持按事件/域名/token/时间过滤查询
- **会话检查**：`check` / `POST /v1/check` 三态判定登录态，响应体强制脱敏
- **localStorage 凭证**：`keys` 列出 key 名（无值），`send --auth-key` 把 localStorage token 注入为 Bearer（同样不出进程）
- **便携凭证库**：`export/import`（AES-256-GCM + scrypt，export 需 `--confirm`），导入后成为 daemon 注入源；`--merge skip|replace` 控制冲突策略，`--store <name>` 多命名库（`serve --store` 可并入 daemon 注入池），`store rotate-key` 主密钥轮换，外加仅 admin 可见的 Prometheus `/v1/metrics` 指标端点（状态类分布、拒绝/脱敏计数、延迟分位——无主机无 URL）
- **保活调度**：`keepalive` 周期性保活会话，失败指数退避，结果进审计；每次执行写入任务历史（`keepalive history`），失败告警钩子在 ok→fail 转换及每 N 次连续失败时触发（webhook 或命令），支持冷却窗口防告警风暴
- **MCP server**：`node src/cli.ts mcp` —— `proxy_request / count / check` 三个工具，MCP 原生 Agent 免写代码；lockdown（`adminCanProxy=false`）同样拦截 proxy/check，`policy defaults`（`--max-cookies`/`--cookie-names`）也约束 MCP 注入
- **生命周期**：`status/stop`（pid 文件）、`install-service`（LaunchAgent 开机常驻）

## 文档导航

| 文档 | 内容 |
|---|---|
| [read-cookies/SKILL.md](read-cookies/SKILL.md) | Agent 技能说明：三种用法、子命令、推荐工作流 |
| [read-cookies/docs/api.md](read-cookies/docs/api.md) | 常驻 API 参考：端点、鉴权、请求/响应字段、已知限制 |
| [read-cookies/docs/security.md](read-cookies/docs/security.md) | 威胁模型：强制不变量、诚实边界、验证方式 |
| [read-cookies/sdk/SDK_INDEX.md](read-cookies/sdk/SDK_INDEX.md) | 100 语言 SDK 索引与 runtime-verified 标记 |
| [README.md](README.md) | English version |

## 实现原理

借鉴 [HackBrowserData](https://github.com/moonD4rk/HackBrowserData) 的读取链路：

| 浏览器 | 存储位置 | 加密 | 读取方式 |
|---|---|---|---|
| Chromium 系 | `<profile>/Network/Cookies`（SQLite） | v10 = AES-128-CBC | 钥匙串 "Safe Storage" → PBKDF2-HMAC-SHA1(saltysalt, 1003, 16B) → AES-CBC（IV=16×0x20）；Chrome 130+ 剥离明文前 32 字节 `SHA256(host)` |
| Firefox | `Profiles/*/cookies.sqlite` | 无 | 直接读 `moz_cookies` |
| Safari | `Cookies.binarycookies` | 无 | 自实现二进制解析 |

浏览器运行时数据库被锁：先复制 DB + WAL/SHM 到临时目录再查询；`node:sqlite` 的时间戳列（>2^53）以 bigint 读取后在 bigint 空间做纪元换算。

## 开发

```bash
cd read-cookies
npm install        # 仅安装 typescript/@types/node（开发依赖）
npm run typecheck  # tsc --noEmit
npm test           # node --test
npm run lint:sdk   # 校验 100 语言 SDK 清点/标记一致性
npm run verify:sdk # 对装有工具链的语言做真实 daemon 实测
```

CI（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）把不需要 macOS 的活全放在 Linux 上：`test-linux`（ubuntu-24.04、Node 24.x）跑 typecheck + 全量测试 + SDK lint + 文档新鲜度 + conformance；`node-floor` 用宣称的最低版本 Node 22.18.0 再跑一遍同一套测试；`verify-linux` 对 runner 上装了工具链的每种语言做真实 daemon 实测。macOS 任务 `verify-macos`（typecheck + 全量测试 + 带钥匙串/Safari 容器路径的 SDK 实测）存在，但**只在手动 dispatch 时触发**：org 是免费套餐（每月 2000 分钟，macOS 按 10 倍计费），2026 年 12 月一次矩阵把额度烧穿后，GitHub 会把后续每次运行的 macOS 任务在第一秒直接取消——起不来的任务同样会把整次运行标红，所以额度恢复前改成手动跑。

## 凭据扫描

每次 push 与 pull request 都会跑 [`.github/workflows/secret-scan.yml`](.github/workflows/secret-scan.yml)：用 [gitleaks](https://github.com/gitleaks/gitleaks) 8.28.0 配合仓库内的 [`.gitleaks.toml`](.gitleaks.toml) 扫**完整 git 历史**。配置保留全部默认规则，只按「文件 **且** 字面量」双重锚定放行两处测试夹具（`test/platform2.test.ts` 的 jwt.io 示例 token、`test/platform19.test.ts` 的合成 `s3cr3t-` 假值）——真实凭据出现在任何其它位置依然会让 CI 失败。公开前对全部 37 个提交的审计结论见 [`docs/audits/2026-12-29-public-repo-secret-audit.md`](docs/audits/2026-12-29-public-repo-secret-audit.md)。

## License

[Apache-2.0](LICENSE)
