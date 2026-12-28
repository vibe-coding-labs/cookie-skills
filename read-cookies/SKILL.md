---
name: read-cookies
description: Use cookies stored by local browsers (Chrome, Edge, Brave, Arc, Opera, Vivaldi, Firefox, Safari) on this macOS machine to make authenticated HTTP requests WITHOUT exposing cookie values to the agent — a CLI one-shot proxy (send), a local HTTP daemon with multi-language SDKs (serve + /v1/request), or value extraction when explicitly needed. Use when the agent needs saved login sessions, needs to replay an authenticated HTTP request with curl, wants to check a login state, or the user mentions 本机 Cookie / 浏览器 Cookie / 登录态 / 复用登录会话 / 带登录态请求 / 导出 Cookie.
---

# Read Cookies（复用本机浏览器 Cookie，值不经过 Agent）

让 Agent 能复用这台 Mac 上各浏览器已保存的登录态发 HTTP 请求。**默认模式下 Cookie 只在本工具进程内解密和注入，Agent 只拿到响应**，不会进入 Agent 的上下文/日志。

**只在获得用户明确授权的机器上使用。Cookie 等同于登录凭据。**

产品官网：<https://vibe-coding-labs.github.io/cookie-skills/> —— 它是什么、解决哪些问题、数据合规如何落地（七条不变式逐条对应 `docs/security.md`）。

## 前置条件

- macOS + Node.js ≥ 22.18（`node src/cli.ts` 直接运行 TypeScript，无需安装依赖）
- 首次解密 Chromium 系 Cookie 时，macOS 会弹出**钥匙串授权对话框**——请用户点击"始终允许"（超时 30 秒自动跳过；serve 模式只需授权一次，之后缓存）
- Safari 数据受 macOS 保护：需在 系统设置 → 隐私与安全性 → 完全磁盘访问权限 中给宿主终端 App 授权

## 三种用法（按推荐顺序）

### 1. `send` — 一次性代理请求（最简单）

Agent 传 URL/方法/请求体，工具自己取 Cookie、注入、发请求，**只返回响应**：

```bash
node src/cli.ts send --url https://api.github.com/user
node src/cli.ts send --url https://example.com/api -X POST --json '{"a":1}' --follow
node src/cli.ts send --url https://httpbin.org/get --param page=2 --param "q=web dev"
node src/cli.ts send --url https://api.example.com/upload -X PUT --data-binary @./photo.jpg --header "content-type: image/jpeg"
```

### 2. `serve` + 多语言 SDK — 常驻本地 HTTP API

```bash
node src/cli.ts serve        # 127.0.0.1:7666，token 在 ~/.read-cookies/token
```

之后用任意语言调 `POST /v1/request`。`sdk/` 提供 **100 种常用语言**的零依赖客户端（`sdk/SDK_INDEX.md` 索引；curl/Python/Node/Go/Rust/Java/Swift 等 8 种已在本机对真实 daemon 实测，其余通过 `sdk/lint.mjs` 结构校验），API 契约见 `docs/api.md`——任何能发 HTTP 的语言都适用：

```bash
python3 sdk/python/read_cookies_client.py request --url https://api.github.com/user
node sdk/node/read-cookies-client.mjs request --url https://api.github.com/user
```

### 3. `cookies` — 直接取值（值默认脱敏；`--reveal` 需用户确认）

```bash
node src/cli.ts cookies --browser chrome --domain github.com --format header           # 值显示为 redacted(len=N)
# 以下命令会向 Agent 输出明文，属于"用户必须批准"的操作，不要自行执行：
#   cookies --reveal（终端键入 yes 才揭示；非交互会话拒绝，需 --yes）
#   keys --reveal（localStorage 值，同上）
#   export（明文便携导出，需 --confirm + 用户确认）
# 每次揭示/明文导出都写审计并打印 PLAINTEXT 警告。
```

## 辅助命令（不解密、不触发钥匙串弹窗）

```bash
node src/cli.ts list                                                # 探测浏览器与数量
node src/cli.ts cookies --browser chrome --domain github.com --count # 匹配条数
```

## 选项

| 选项 | 说明 |
|---|---|
| `--browser <key\|all>` | chrome / edge / brave / arc / opera / vivaldi / chromium / firefox / safari / all（默认 all） |
| `--domain <host>` | 按域名后缀匹配，可重复（cookies/count 用；send 自动按 URL 域名匹配） |
| `--name <name>` | 精确匹配 Cookie 名，可重复 |
| `--profile <name>` | 只读指定 profile 目录（如 `Default`） |
| `--format <type>` | cookies: `json`/`header`/`netscape`；send: `json`/`text` |
| `--expired` / `--redact` / `--reveal` / `--limit <n>` / `--count` | 含过期 / 脱敏（**值默认就脱敏**）/ 打印真实值（**需用户在终端键入 yes 确认；非交互会话拒绝，Agent 不得自行传 --yes 代批**；写审计）/ 限量（默认 1000，按创建时间倒序）/ 只计数 |
| send 专用 | `--method`（任意动词含 WebDAV）`--data <体\|@文件>` `--data-binary @文件`（二进制）`--json <体>` `--param "k=v"` `--header "K: V"` `--follow` `--max-redirects` `--timeout <秒>` `--output <文件>`（落盘的是脱敏后的响应；原始字节需显式 `--no-scrub`，写审计） |
| serve 专用 | `--port <n>`（默认 7666）`--token-file <路径>` `--rotate-token` |

## 推荐工作流

1. `list` / `cookies --count` 探路（不解密、无弹窗）；
2. 用 `send` 或 `serve`+SDK 发起业务请求——Cookie 不出工具；
3. 只有当用户明确要"导出/给我 Cookie 值"时才用 `cookies`（此时值会进入 Agent 上下文，注意不要写入日志或外发）。

## 凭证平台能力（治理层）

```bash
node src/cli.ts policy deny "*.bank.cn"        # 域名策略：deny 优先于一切
node src/cli.ts policy token add ci --domains github.com --max-cookies 5 --cookie-names user_session   # 作用域 token + 数量/名单限制
node src/cli.ts policy lockdown               # Agent 默认关闭：default=deny + admin token 只管治理，注入必须用签发的 token
node src/cli.ts policy scrub-required on      # 组织级强制脱敏：/v1/request、CLI send、MCP 三处一律拒绝 scrubSecrets:false / --no-scrub
node src/cli.ts audit verify                  # 链校验 + 锚点校验的组合判定（ok = chain.ok && anchor.ok）
node src/cli.ts audit anchor sign             # 用 workspace 里的 HMAC key（0600，只打印 12-hex 指纹）给链头/链尾/count 签名
node src/cli.ts audit anchor export witness.json   # 导出外部见证（只有 head/tail/count，无任何审计记录，0600）
node src/cli.ts audit anchor import witness.json   # 导入后每次 verify 都会交叉核对（compare 单独核对某个文件）
node src/cli.ts authorize request <agent> --domains github.com   # 【Agent 跑】登记待授权请求（无任何权限）
node src/cli.ts authorize approve <agent> --days 30 --max-cookies 5   # 【用户跑】先显示授予内容，要求输入 yes 确认（脚本用 --yes）
node src/cli.ts authorize approve <agent> --days 30 --code <id>      # --code 校验申请码，批错请求直接拒绝
node src/cli.ts authorize status <agent> | revoke <agent>        # 查看剩余有效期 / 立即吊销
node src/cli.ts authorize prune                                  # 清理已过期凭证（策略文件收纳）
node src/cli.ts audit show --limit 20          # 审计：token 指纹/域名/注入数（无 Cookie 值，query 已剥除）
node src/cli.ts audit query --status 5xx --since 24h --group-by host   # 组合条件查询 + 分组统计
node src/cli.ts audit query --method POST --redactions-min 1 --export incidents.csv   # 导出 CSV（仅脱敏字段）
node src/cli.ts audit report --format text                    # 审计汇总报告（Markdown；--format json 出机器可读）
node src/cli.ts snapshot save before-cleanup --snapshot-domain github.com   # 会话快照（值只存 sha256 前 16 位）
node src/cli.ts audit sync && node src/cli.ts audit stats --by host   # 审计镜像进 workspace DuckDB（可选依赖），SQL 聚合分析
node src/cli.ts storage status               # workspace 布局：每个文件/大小/DuckDB 可用性
node src/cli.ts storage verify               # 存储层体检：审计链/JSON 完整性/文件权限/manifest
node src/cli.ts storage backup --keep 5 / backups / restore <名> --confirm   # 备份（保留最新 n 份）与恢复
node src/cli.ts snapshot diff before-cleanup after-cleanup    # 快照差异：added/removed/changed（值变更）/unchanged
node src/cli.ts policy explain github.com /api/x --token-name ci   # 策略判定逐步追踪（dry-run，不含明文）
node src/cli.ts check --url https://github.com/notifications --indicator github   # 会话存活三态判定
node src/cli.ts keys --browser chrome --auth-origin https://example.com           # localStorage 凭证 key 名（无值）
node src/cli.ts send --url https://api.example.com/me --auth-key auth_token --auth-origin https://example.com  # localStorage 凭证注入为 Bearer
node src/cli.ts export --domain github.com --confirm --passphrase p --out out.json   # 加密便携导出
node src/cli.ts import --in out.json --passphrase p     # 导入本机加密凭证库（可作为注入源）
node src/cli.ts keepalive add --name gh --url https://github.com --interval 60        # 会话保活（daemon 执行）
node src/cli.ts status / stop               # daemon 生命周期（pid 文件）
node src/cli.ts install-service             # LaunchAgent 开机常驻（uninstall-service 反向）
node src/cli.ts mcp                         # MCP stdio server：tools = proxy_request/count/check
```

- **策略判定顺序**：显式 deny > token 作用域 > 显式 allow > default；401=未知 token，403=已认证但被拒；
- **Agent 授权流（默认关闭，凭证带 TTL）**：Agent 首次调用必然 401/403（401 文案直接指路授权流；过期 403 带 `hint` 指名重授权命令）→ Agent 跑 `authorize request <名字>`（只登记请求，零权限，带随机申请码）→ 用户跑 `authorize approve <名字> --days 7|30`：**先展示授予摘要（域名/天数/上限/申请码），必须键入 yes 才真正发凭证**（非交互会话拒绝执行，须显式 --yes；`--code` 可校验申请码防批错请求）→ 签发**有有效期的凭证**，明文只写进 `~/.read-cookies/agents/<名字>.token`（0600，Agent 用 `READ_COOKIES_TOKEN_FILE` 读取，不进聊天上下文）；**有效期内不再重复授权；一旦过期 daemon 403 token expired，必须重新 approve**（重签即吊销旧凭证）；`authorize revoke` 随时提前吊销；全程写审计（authorize_grant/revoke）；
- **回环硬约束**：daemon 只允许绑定 127.0.0.1 / localhost / ::1，任何其他 host 在启动时直接抛错拒绝，listen 后还会二次校验实际绑定地址必须是回环——**不可能暴露到局域网**；
- **组织级强制脱敏（`policy scrub-required on`，默认 off）**：开启后 `scrubSecrets:false` / `--no-scrub` 在**每一个入口**都被拒绝——daemon `/v1/request` 403、CLI `send`/`check` exit 2、MCP `cookies_proxy_request` 工具报错——三处用的是同一句 `SCRUB_REQUIRED_MESSAGE`（`src/policy.ts`）：`policy denied: response scrubbing is mandatory (scrubRequired=true) — scrubSecrets:false / --no-scrub is refused; use the scrubbed response or ask the user to run `policy scrub-required off``；每次拒绝写 `policy_deny` 审计（detail `scrubRequired=true: ...`），开关本身写 `policy_change`。默认 off 时逐请求退出仍然可用并被记为 `scrub=off`（可见的选择，而不是被偷偷拿掉）；
- **审计锚点与外部见证（`audit anchor`）**：哈希链只能发现"改中间/删中间"，攻击者把整份日志重算一遍仍然自洽——`audit anchor sign` 用 workspace 内 HMAC-SHA256 key（`audit-anchor.key`，0600，32 字节随机，**只打印 12-hex 指纹，永不打印 key**）给链头/签名位置哈希/记录数签名；`audit anchor export <file>` 导出 0600 的 witness（只有 `version/exportedAt/head/tail/count`，**不含任何审计记录/URL/Cookie 材料**），`compare`/`import` 可离线交叉核对；`audit verify` 现在返回组合判定 `ok = chain.ok && anchor.ok`，状态具体到 `unsigned`/`count-short`/`head-mismatch`/`tail-mismatch`/`sig-mismatch`/`key-missing`/`key-replaced`/`anchor-corrupt`（witness 侧另有 `witness-corrupt`/`count-mismatch`）。诚实边界：key 与日志同机，能同时改日志又拿到 key 的人可以重签——witness 放在异机/离线才是不依赖 key 的那一层；
- **Cookie 数量控制**：token 级 `--max-cookies`（超限 403 cookie_cap，不静默截断）+ `--cookie-names` 名单（过滤候选集），`policy defaults` 提供兜底，token 值优先；`adminCanProxy=false`（`policy admin-proxy off` / `policy lockdown`）把管理 token 限制在治理面，Agent 拿到 admin token 也注入不了任何 Cookie；
- **存储运维**：`storage verify` 一键体检（审计哈希链、全部 JSON 可解析、文件权限 0600、manifest 存在——坏数据不再被容错读取静默吞掉）；`storage backup --keep n` 原子文件快照（自动清理只留最新 n 份，子目录一并覆盖），`storage restore <名> --confirm` 恢复（增量覆盖，恢复后请 verify）；manifest `workspace.json` 记录 schema 版本与创建时间；
- **Workspace 存储层**：`src/workspace.ts` 是所有落盘路径的唯一来源——用户主目录下的隐藏目录 `~/.read-cookies`（`READ_COOKIES_HOME` 可重定向）统一承载审计（JSONL 源 + audit.duckdb 分析副本）、policy/usage、加密凭证库、快照、agent 凭证、daemon pid 等；路径一律函数解析（绝不模块加载期冻结）；`storage status` 展示布局与 DuckDB 可用性；
- **审计全覆盖**：授权 token 的**申请**（authorize_request：agent/域名/申请码）、授予/吊销/清理、每次 Cookie **读取**（cookie_read：browser/域名/数量，含 --count）、send/check 代理请求（CLI 与 daemon 同一审计，tokenFp=local-cli 标记本地直连）、localStorage key 列举（keys_read）、count（域名+数量）——不跑 daemon 也逃不掉审计；JSONL、5MB 轮转、0600，绝不记录 Cookie 名/值，URL query 强制剥除；sha256 哈希链防篡改（`audit verify`，支持多进程交错写入与分段重启）；`audit query` 支持组合条件（`--since/--until/--method/--status <N>|<Nxx>/--redactions-min/--detail/--token-name/--host`）、`--group-by event|host|tokenName|method|status` 分组统计、`--export <file>` 导出 RFC 风格 CSV（只含脱敏后的审计字段）；整份日志被重算的情况由 **HMAC 签名锚点 + 外部见证**兜底（见上）；
- **MCP**：`node src/cli.ts mcp` 提供三个工具（proxy_request/count/check），进程边界即授权，同样走策略与审计；`adminCanProxy=false`（lockdown）对 MCP 同样生效——proxy/check 直接返回 isError 并指路 scoped token，只读的 count 不受影响；`policy defaults --max-cookies/--cookie-names` 也约束 MCP 注入；
- **便携库**：`store.json` AES-256-GCM 加密落盘，密钥优先存登录钥匙串（`security` 一次性授权）；export 需要 `--confirm`；import 支持 `--merge skip|replace` 冲突策略（默认 skip：已有条目不被导入覆盖）与 `--store <name>` 命名多库（`store.<name>.json`，`serve --store <name>` 可把命名库并入 daemon 注入池）；`store list` 清单、`store rotate-key` 换新 32 字节密钥并整体重加密（设置 READ_COOKIES_STORE_KEY 时拒绝执行）。
- **会话快照**：`snapshots.json`（0600，上限 100 条）按 host+name+path 记录 Cookie 身份与值哈希（sha256 前 16 位），`snapshot diff` 区分新增/移除/值轮换/未变——可回答"会话是否被轮换/过期"而值从不落盘；
- **策略解释器**：`explainPolicy` 与 evaluate() 逐阶段同构（deny-rules → routes → token-scope/domains/paths → allow-rules → default），返回每步命中详情与最终判定一致性核验（`agreesWithEvaluate`，按 token 名追踪时为 null——无法用明文重放 evaluate）；
- **保活历史与告警**：每次 keepalive 执行写入历史环形缓冲（`keepalive history [--job <n>]`）；失败告警钩子 `keepalive alert url <webhook> | command <argv> | every <n> | clear`，在 ok→fail 转换及每 N 次连续失败时触发（webhook POST / 命令 stdin JSON，尽力而为）；`keepalive alert every <n>` 配合冷却窗口（`cooldownMinutes`）防止风暴，只有成功送达的告警才计入冷却。

## 安全边界（工具侧保证）

- **域名作用域**：只注入与目标 URL 域名后缀匹配的 Cookie（host-only Cookie 不发给子域，secure Cookie 不发 http），重定向逐跳重新匹配，跨域自动丢弃 `authorization`——github 的 Cookie 不可能被带去别的域名；
- **响应剥离与回显脱敏**：上游的 `Set-Cookie` 被丢弃（只报数量），所有端点都不返回 Cookie 名/值；本请求注入过的每个 Cookie 值/localStorage 凭证都会登记，响应体（含 base64）、响应头、重定向 Location 与最终 URL 默认做字面值扫描，命中即替换为 `[REDACTED:*]` 并计数进审计——echo 端点/调试页把值回显进响应默认也读不到；**是否脱敏由调用方决定**：`send --no-scrub`（或 spec `scrubSecrets:false`）可拿字节级原样响应，关闭行为写审计（`scrub=off`）；组织用 `policy scrub-required on` 可把这条退出通道整体关死（三入口统一拒绝）；域名作用域注入不受影响；
- **导出默认脱敏**：`cookies` 命令默认把值显示为 `redacted(len=N)`，`--reveal` 才输出明文——揭示是需要用户确认的动作（终端键入 yes，非交互会话拒绝），每次 reveal 写 `cookie-export` 审计并向 stderr 打印 PLAINTEXT 警告；`keys --reveal` 与明文 `export` 同样走确认门；
- **本地隔离**：daemon 只监听 127.0.0.1，除 `/health` 外都要求 Bearer token（自动生成于 `~/.read-cookies/token`，0600）；本地 CLI `send`/`check` 与 daemon 走同一 `gateLocalRequest` 策略（deny/lockdown/cookie 上限/审计），不跑 daemon 也绕不过去。

## 实现原理（借鉴 HackBrowserData 的读取链路）

- **Chromium 系**：Cookie 存于 `<profile>/Network/Cookies`（SQLite，先复制到临时目录再读）。`encrypted_value` 用 v10 前缀 AES-128-CBC：密钥 = PBKDF2-HMAC-SHA1(钥匙串 "Safe Storage" 条目, "saltysalt", 1003 轮, 16 字节)，IV 为 16 个 `0x20`；钥匙串条目通过 `security find-generic-password -wa <浏览器名>` 读取。Chrome 130+ 解密后剥离明文前 32 字节 `SHA256(host_key)`。
- **Firefox**：`Profiles/*/cookies.sqlite` 明文直读。**Safari**：自实现 `Cookies.binarycookies` 二进制解析。

零运行时依赖：只用 Node 内置模块（`node:sqlite`、`node:crypto`、`node:http`/`fetch`）。测试：`npm install && npm test`（含代理链路端到端与回显脱敏专项）；`npm run conformance` 用同一份场景清单（sdk/conformance/cases.json）驱动 8 种语言 SDK 客户端 + daemon 原始 HTTP 协议用例做一致性验证。威胁模型见 docs/security.md。
