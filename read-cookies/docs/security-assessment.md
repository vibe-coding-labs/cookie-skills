# 安全合规评估报告（2026-12-28）

本报告回答三个问题：**这个项目做到什么程度了？它现在靠什么挡住模型直接读到 Cookie 明文？这一轮加固之后，剩下哪些信任假设和残留风险？**

- 代码基线：`main` 分支，本轮加固提交之前的 `55dafc3`（batch 14）。
- 验证基线：`npm run typecheck` 无输出，`npm test` 连续两轮 **251/251 通过**（32 个测试文件）。
- 机制清单以 `docs/security.md` 为准；本报告是对它的成熟度评估与差距分析。

---

## 1. 成熟度评估

### 1.1 规模与覆盖

| 维度 | 现状 |
|---|---|
| 源码 | `src/` 36 个模块，约 9.6k 行 TypeScript（`node` 直接运行，无运行时依赖） |
| 测试 | 32 个文件、约 6k 行、251 个用例，真实文件格式夹具（LevelDB/SSTable/SQLite/Cookies.binarycookies） |
| 文档 | `docs/security.md`（安全契约，含"不保证什么"）、`docs/api.md`（HTTP API + 多语言调用）、`SKILL.md`（Agent 侧操作手册）、中英 README |
| 多语言 | `sdk/` 100 种语言客户端 + 8 种语言真实 daemon 联调 + conformance/lint/selftest 脚本 |
| 入口 | CLI 一次性代理（`send`/`check`）、`serve` 本地 HTTP daemon（回环 + Bearer）、MCP stdio server |
| 运维 | LaunchAgent 自启动、keepalive 定时保活、快照 diff、审计查询/报表/哈希链校验、存储备份恢复 |

### 1.2 分层结论

| 层面 | 成熟度 | 说明 |
|---|---|---|
| 核心能力（读 Cookie、注入、代理） | **成熟** | Chromium/Firefox/Safari 三族、钥匙串/Keychain 解密、加密存储 v2、导入导出、多跳重定向逐跳复核 |
| 防泄漏（本报告重点） | **成熟（本轮补齐三处缺口）** | 详见第 2、3 节；原有 daemon 侧机制完整，缺口集中在 CLI/MCP/落盘/明文揭示四个面上，本轮全部封堵 |
| 审计与可追溯 | **成熟** | 每次读取/代理/授权/导出均落审计；JSONL、0600、5MB 轮转、sha256 哈希链防篡改；可选 DuckDB 分析副本 |
| 策略与身份 | **成熟** | 域名 allow/deny、路径模式、token 作用域/预算/限速、cookie 数量与名单上限、lockdown（`adminCanProxy=false`）、首用授权 TTL 凭据 |
| 跨语言 SDK | **成熟** | 100 语言，CI 里做结构与协议一致性校验 |
| 平台适配 | **单平台实测** | 代码与设计面向 macOS；本仓库只能在 Linux 上做构建/单测级验证，真机钥匙串/TCC 授权流程需在 Mac 上人工验收 |
| 合规表述 | **成熟** | 明确写出"同用户进程不在防护范围""目标站点总会看到自己的 Cookie"等诚实边界，不夸大 |

**总体判断：这不是一个原型，而是一个功能面已完整的工具。** 它的薄弱点从来不是功能，而是**"默认安全"的覆盖面**——在本轮之前，防明文的强约束只完整覆盖 daemon 这一条入口，CLI 与 MCP 属于"约定安全"而非"强制安全"。这正是本轮加固要解决的问题。

---

## 2. 加固前：当前是如何避免模型直接读到 Cookie 明文的

把机制按"**值从哪里出去**"归类，逐一说明它是**代码强制**还是**仅约定**。

### 2.1 正常使用路径（代码强制）

| # | 机制 | 实现位置 | 强制？ |
|---|---|---|---|
| 1 | **默认代理模式**：Agent 只传 URL，工具进程内解密+注入，只把响应交给 Agent | `httpproxy.ts` `executeProxiedRequest`；CLI `send`；daemon `POST /v1/request` | 强制 |
| 2 | **域名作用域注入**：Cookie 仅当 host 后缀匹配（host-only 不发给子域）、path 匹配、secure 不走 http；每次重定向重新裁决 | `httpproxy.ts` `shouldInject` + 逐跳复核 | 强制 |
| 3 | **响应回显脱敏**：注入的每个值登记进 `SecretScrubber`，响应 body（文本 + base64 三种字节对齐）、响应头、重定向 Location、最终 URL 全部替换为 `[REDACTED:...]` | `redact.ts` + `httpproxy.ts` | 强制（可按请求 `--no-scrub` 退出，退出必审计） |
| 4 | **不返回凭据材料的接口**：`/v1/metrics`、`/v1/audit/*`、`/v1/policy/explain` 按构造只含计数/哈希/指纹 | `metrics.ts` / `audit.ts` / `policyexplain.ts` | 强制 |
| 5 | **`cookies` 输出默认脱敏**：值为 `redacted(len=N)`，只有 key 名 + 长度指纹 | `cli.ts` `redactValues(cookies, !revealValues)` | 强制 |
| 6 | **`keys` 默认只列名**：localStorage 值默认 `redacted(len=N)` | `keysview.ts` `maskKeyValues` | 强制 |
| 7 | **异常路径脱敏**：网络失败的报错信息也过 scrubber | `httpproxy.ts` 错误分支 | 强制 |

### 2.2 可能在上下文里留下明文出口（加固前为"约定/局部强制"）

| # | 出口 | 加固前状态 | 风险 |
|---|---|---|---|
| A | `cookies --reveal`（CLI） | 无确认门：Agent 直接传参即打印明文到 stdout | **高**：一次提示词注入即可让 Agent 自己揭示 |
| B | `keys --reveal`（CLI） | 无确认门，同上（localStorage 里的 Bearer token 同样敏感） | **高** |
| C | `export` 明文导出（CLI） | 仅要求 `--confirm`，Agent 可自己加；无 passphrase 时文件是明文 JSON | **中高**：值落到磁盘，教练可再 `cat` |
| D | `send --output <file>` / daemon `saveTo` | 落盘写的是**原始响应**，绕过了回显脱敏（脱敏只作用于返回给调用方的响应流） | **高**：反射式回显 + 落盘 = 明文落盘 |
| E | CLI 本地直连 `send`/`check` | 不读 policy：`policy` 的 deny/lockdown/cookie 上限对 CLI **不生效**；Agent 可绕开 daemon 用 CLI 走任意域名 | **中高**（配置层面不一致） |
| F | MCP stdio server | 原实现用 `evaluate(policy, ADMIN, true, …)` 且无 `withCookieControls`：`adminCanProxy=false`（lockdown）与 `defaults` cookie 上限对 MCP **不生效** | **中高**（热点进程恰是 Agent 自己） |
| G | 审计完整性 | 已强制（哈希链 + 0600），本轮未涉及 | — |

> 换句话说，**加固前：daemon 这条路是"铁门"，CLI 与 MCP 这两条路是"木门 + 贴纸写着请勿打开"。** MCP stdio 恰恰是 Agent 最常走的进程，因此 F 是最该优先补的。

### 2.3 审计面（加固前后都强制）

`cookie_read`、`cookie-export`、`keys_read`、`export`、`token`（请求/授予/吊销/清理）、`send`/`check`、`policy_deny`、`scrub=off` —— 每次读与每次退出脱敏都有记录，且**审计里绝不存 Cookie 值本身**（只存名称/数量/指纹/哈希）。这部分在 batch 11–12 已经是强约束。

---

## 3. 本轮加固：改了什么、改后是什么状态

### 3.1 对照表（加固前 → 加固后）

| 出口 | 加固前 | 加固后 | 关键代码 |
|---|---|---|---|
| A `cookies --reveal` | 直接打印明文 | **TTY 键入 `yes` 才打印；非交互会话直接拒绝（exit 2，stdout 无值）；每次 reveal 写 `cookie-export` 审计 + stderr 大声警告** | `cli.ts` `runCookies` + `confirm.ts` |
| B `keys --reveal` | 直接打印明文 | 同一确认门（复用 `confirmPlaintext`，非交互拒绝）；`keys_read` 审计 detail 记 `revealed=` | `cli.ts` `runKeys` + `confirm.ts` |
| C `export` | `--confirm` 即可 | `--confirm` **且**（有 passphrase 或经确认门）：明文导出需用户确认，加密导出免交互 | `cli.ts` `runExport` |
| D `--output` / `saveTo` | 原样落盘 | **落盘内容按 contentType 走与 stdout 相同的 scrubber**（文本/二进制分别处理，响应头与 URL 也 scrub）；`ProxyResponse.saved` 说明 `scrubbed(N)` 还是 `raw (scrub disabled)`；`--no-scrub` 时审计记 `scrub=off` | `httpproxy.ts` saveTo 分支 |
| E CLI 本地直连 | 不读 policy | `gateLocalRequest`：与 daemon 同一套 `evaluate` + `withCookieControls` + rate/budget + 逐跳复核；身份链 `--token-file` → `READ_COOKIES_TOKEN_FILE` → 匿名=admin；`adminCanProxy=false` 时拒绝注入 | `localgate.ts`，`cli.ts` `runSend`/`runCheck` |
| F MCP | 绕过 lockdown 与 defaults | `adminCanProxy=false` → `cookies_proxy_request`/`cookies_check` 拒绝并给出"改用 scoped token + daemon"的可解释错误；`policy.defaults` 的 `maxCookies`/`cookieNames` 对 MCP 生效（超出抛 `CookieCapError`，绝不静默截断）；`cookies_count` 只读面保留 | `mcp.ts` |
| 文档 | 分散、含旧说法 | `security.md` 扩 §4 确认门、新增 §4b"三类入口同一把锁"、lockdown 段补 CLI/MCP、Verifying 段登记新测试；`api.md` 修正 saveTo 说明；`SKILL.md` 移除可直接复制的 reveal/export 命令，改为"需用户批准，不得自行执行"；中英 README 同步 | `docs/`、`SKILL.md`、`README*.md` |

### 3.2 测试证据（本轮新增 5 个套件、39 个用例）

| 套件 | 用例数 | 覆盖 |
|---|---|---|
| `test/platform15.test.ts` | 5 | keys 默认只出指纹；`--reveal` 非交互拒绝；`--reveal --yes` 揭示+警告+审计；**真实 PTY：输 no 中止 / 输 yes 揭示** |
| `test/platform16.test.ts` | 10 | `gateLocalRequest`：deny 域名、allow 域名、scoped token 的 domains/paths/maxCookies、无 policy 文件保持兼容、`CookieCapError` |
| `test/platform17.test.ts` | 10 | 明文确认门（cookies/keys/export）单测 + **真实 PTY 端到端**；stdin 关闭不算 hang |
| `test/platform18.test.ts` | 7 | saveTo 落盘不含注入值（文本/JSON/二进制/响应头）；ECHO 复现；`--no-scrub` 原样落盘并审计；不可达不写文件；CLI `--output` e2e |
| `test/platform19.test.ts` | 7 | MCP：`adminCanProxy=false` 拒绝（dispatch + stdio e2e 双通道）、`defaults.maxCookies` 超限抛 `CookieCapError` 且服务端未收到 Cookie、`defaults.cookieNames` 收窄候选 |

全量：`npm run typecheck` 无输出；`npm test` 连续两轮 **251/251 通过**。

### 3.3 加固后的安全不变量（面向"模型能查 Cookie 但读不到明文"）

```
        Agent（可能被提示词注入）
              │ 只能传 URL / 方法 / 请求体
              ▼
   ┌──────────────────────────┐
   │ CLI send / daemon / MCP   │  ← 三条入口同一套 policy：
   │ gateLocalRequest /        │    域名 allow-deny、token 作用域、
   │ server.evaluate /         │    cookie 上限与名单、lockdown、
   │ mcp.evaluate+defaults     │    rate/budget、逐跳复核
   └──────────────┬───────────┘
                  ▼
       本工具进程：解密 → 作用域注入 → 发请求
                  ▼
       响应先过 scrubber（body/headers/URL/Location/落盘）
                  ▼
              Agent 只拿到脱敏后的响应
```

- **没有任何常规输出路径带 Cookie 明文**：stdout、daemon 响应、MCP 结果、落盘文件，全部在 scrubber 之后。
- **明文需要"人"的动作**：`--reveal`、明文 `export` 需要用户本人在 TTY 键入 `yes`；Agent 在无可交互终端时被硬拒绝（exit 2），不能用 `--yes` 代批（`--yes` 是用户在脚本里显式同意的形式，不是 Agent 的默认路径）。
- **每一次取值/代理/导出/退出脱敏都进审计**：即便 Agent 用 `--no-scrub`，也会在审计里留 `scrub=off`。

---

## 4. 残留风险与信任假设（诚实边界）

这些是**设计上接受、但需要用户知晓**的边界，不是本轮能"修掉"的东西：

| 风险 | 说明 | 缓解 |
|---|---|---|
| **同用户进程（含 Agent 自身 shell）** | Agent 与本工具同权限，理论上可直接读 Cookie 数据库、keychain（经用户同意）、token 文件 | 这是操作系统权限模型问题，工具只能做到"可疑路径都留痕"；真正隔离需沙箱化 Agent |
| **`--no-scrub` 被 Agent 拿来绕过脱敏** | 这是显式的、审计留痕的退出开关；恶意/被注入的 Agent 可能直接用它 | 审计会记录 `scrub=off`；策略上可要求 Agent 永不用 `--no-scrub`（SKILL.md 已写明）；ultimately 需要调用方自律 |
| **`--yes` 代批** | 用户若在脚本里写 `--yes`，等价于对所有后续 reveal 授权 | 这是用户显式行为；生产环境应在无 TTY 场景移除 `--yes` 习惯 |
| **非精确/短值回显** | 目标站点对值做哈希/截断/切分，或值本身 < 8 字节，substring 匹配失效 | 已知限制，`security.md` 已写明；短值不参与自由文本 scrub |
| **目标站点永远能看到自己的 Cookie** | "复用登录态"的语义决定，无法撤发 | 用 `policy` 先收窄域名再指过去 |
| **审计哈希链是防篡改非防伪** | 能检测被改，不能阻止有权者重建整条链 | 定期 `audit verify` + 异地副本 |
| **真机 macOS 验证** | 本仓库在 Linux 上只能做构建/单测；钥匙串/TCC 授权、Safari 全磁盘访问需在 Mac 真机验收 | CI 不能替代真机；发布前必须在 Mac 上跑一遍端到端 |
| **跨语言 SDK 覆盖面** | 100 种语言中 8 种实测，其余靠结构/协议一致性校验 | 新语言接入前先跑 `sdk/conformance.mjs` |

> **一句话**：工具已经把"模型能读明文的最短路径"堵死了——常规输出全脱敏、明文需真人确认、每条路径都有审计；**它不能替你隔离 Agent 的权限**，这一层要靠沙箱。

---

## 5. 结论

1. **完善度**：功能面完整（36 模块、100 语言 SDK、daemon/CLI/MCP 三条入口、策略/审计/存储/保活全套），不是半成品；文档把边界写得很诚实。
2. **加固前的真实状态**：daemon 是铁门，**CLI 与 MCP 是木门**——`--reveal`、`export` 明文、`--output`/`saveTo` 落盘、CLI 直连不读 policy、MCP 绕过 lockdown 与 cookie 上限，这五个口子在加固前都是"约定/可被 Agent 直接利用"。
3. **本轮之后**：五个口子全部封堵（三条入口同一套 policy + 明文确认门 + 落盘脱敏 + 审计全覆盖），**"能用 Cookie 但不读明文"从"约定"变成了"代码强制"，且有 39 个新用例守住它**。
4. **真正的残余风险**是**权限层**（同用户进程）而非**本工具的输出层**；要彻底做到"模型物理上够不到 Cookie"，需要把 Agent 放进沙箱（独立 uid / 独立 home / 网络出口白名单），那不是本工具能单独完成的。

复核方式：在 `read-cookies/` 下跑

```bash
npm run typecheck && npm test
node --test test/platform15.test.ts test/platform16.test.ts test/platform17.test.ts test/platform18.test.ts test/platform19.test.ts
```

两者全绿即本报告所述"已封堵"成立；任一失败都意味着某条防线回退。
