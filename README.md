# cookie-skills

面向 AI Agent 的技能（Skills）仓库。当前包含：

## read-cookies — 复用本机浏览器 Cookie（值不经过 Agent）

TypeScript 编写的 Agent 技能：让 Agent 能用这台 Mac 上各浏览器已保存的登录态发 HTTP 请求，而 **Cookie 只在工具进程内解密和注入，Agent 只拿到响应**。也保留显式导出 Cookie 值的能力（需用户明确要求）。

**支持浏览器**：Chrome / Chrome Beta / Edge / Brave / Chromium / Arc / Opera / OperaGX / Vivaldi / Yandex / CocCoc（Chromium 系，解密）、Firefox（明文）、Safari（binarycookies 解析）。

**零运行时依赖**：仅用 Node ≥ 22.18 内置能力（`node:sqlite` / `node:crypto` / `node:http`），`node src/cli.ts` 直接运行，无需 `npm install`。**SDK 覆盖 100 种常用语言**（`sdk/`，59 种原生 HTTP + 41 种 curl 兜底，全部只用标准库），其中 8 种已在本机对真实 daemon 实测。

快速上手见 [read-cookies/SKILL.md](read-cookies/SKILL.md)，HTTP API 文档见 [read-cookies/docs/api.md](read-cookies/docs/api.md)，100 语言 SDK 索引见 [read-cookies/sdk/SDK_INDEX.md](read-cookies/sdk/SDK_INDEX.md)。

### 一眼看懂

```bash
cd read-cookies

# 方式一：一次性代理 —— Agent 传 URL，Cookie 在工具内注入，只返回响应
node src/cli.ts send --url https://api.github.com/user

# 方式二：常驻本地 API —— 任意语言通过 HTTP 调用（100 语言 SDK 在 sdk/）
node src/cli.ts serve &
python3 sdk/python/read_cookies_client.py request --url https://api.github.com/user

# 辅助：探测 / 计数（不解密、不触发钥匙串）
node src/cli.ts list
node src/cli.ts cookies --browser chrome --domain github.com --count

# 显式导出值（仅在用户明确要求时）
node src/cli.ts cookies --browser chrome --domain github.com --format header
```

### Cookie 不经过 Agent 的原理

```
Agent ──(URL/方法/请求体)──▶ read-cookies ──(注入 Cookie)──▶ 目标网站
Agent ◀──(只有响应)─────────   ◀──────────────────────┘
```

- **域名作用域注入**：只注入与目标 URL 域名后缀匹配的 Cookie（host-only 不发子域、secure 不发 http）；重定向逐跳重新匹配，跨域丢弃 `authorization`；
- **响应剥离**：上游 `Set-Cookie` 被丢弃（只报数量），所有端点不返回 Cookie 名/值；
- **本地隔离**：daemon 只监听 127.0.0.1，Bearer token 自动生成于 `~/.read-cookies/token`（0600）。

### 凭证治理（v1 平台能力）

- **域名策略**：`policy` 子命令管理 deny/allow 与**作用域 token**（sha256 入库、明文只显示一次）——不同 Agent 可拿不同域名权限
- **审计日志**：JSONL 落盘（token 指纹、域名、注入数），query 强制剥除，5MB 轮转，`audit show/clear`
- **会话检查**：`check` / `POST /v1/check` 三态判定登录态，响应体强制脱敏
- **localStorage 凭证**：`keys` 列出 key 名（无值），`send --auth-key` 把 localStorage token 注入为 Bearer（同样不出进程）
- **便携凭证库**：`export/import`（AES-256-GCM + scrypt，export 需 `--confirm`），导入后成为 daemon 注入源
- **保活调度**：`keepalive` 周期性保活会话，失败指数退避，结果进审计
- **MCP server**：`node src/cli.ts mcp`——`proxy_request/count/check` 三个工具，MCP 原生 Agent 免写代码
- **生命周期**：`status/stop`（pid 文件）、`install-service`（LaunchAgent 开机常驻）

### 安全边界

- Cookie 等同登录凭据：只在你拥有/获得明确授权的机器上使用，遵守当地法律；显式导出值时不要写入日志或对外传输（提供 `--redact` 脱敏模式）。
- Chromium Cookie 的解密密钥存于 macOS 钥匙串，首次读取会弹系统授权框，需用户本人确认；拒绝则只输出元数据。
- Safari 数据受 macOS TCC 保护，需给宿主终端授予"完全磁盘访问权限"。

### 实现原理（借鉴 [HackBrowserData](https://github.com/moonD4rk/HackBrowserData)）

| 浏览器 | 存储位置 | 加密 | 读取方式 |
|---|---|---|---|
| Chromium 系 | `<profile>/Network/Cookies`（SQLite） | v10 = AES-128-CBC | 钥匙串 "Safe Storage" → PBKDF2-HMAC-SHA1(saltysalt, 1003, 16B) → AES-CBC（IV=16×0x20）；Chrome 130+ 剥离明文前 32 字节 `SHA256(host)` |
| Firefox | `Profiles/*/cookies.sqlite` | 无 | 直接读 `moz_cookies` |
| Safari | `Cookies.binarycookies` | 无 | 自实现二进制解析 |

浏览器运行时数据库被锁：先复制 DB + WAL/SHM 到临时目录再查询；`node:sqlite` 的时间戳列（>2^53）以 bigint 读取后在 bigint 空间做纪元换算。

### 开发

```bash
cd read-cookies
npm install        # 仅安装 typescript/@types/node（开发依赖）
npm run typecheck  # tsc --noEmit
npm test           # node --test（36 个用例）
npm run lint:sdk   # 校验 100 语言 SDK 清点/标记一致性
npm run verify:sdk # 对装有工具链的语言做真实 daemon 实测
```

## License

Apache-2.0
