---
name: read-cookies
description: Read cookies stored by local browsers (Chrome, Edge, Brave, Arc, Opera, Vivaldi, Firefox, Safari) on this macOS machine, decrypt Chromium cookies via the macOS Keychain, and output them as JSON / Cookie header / Netscape format for making authenticated requests. Use when the agent needs saved login sessions, needs to replay an authenticated HTTP request with curl, wants to check a login state, or the user mentions 本机 Cookie / 浏览器 Cookie / 登录态 / 复用登录会话 / 导出 Cookie.
---

# Read Cookies（读取本机浏览器 Cookie）

让 Agent 能读取这台 Mac 上各浏览器已保存的 Cookie（含解密），用于需要登录态的场景：带凭据重放请求、检查登录状态、诊断会话问题。

**只在获得用户明确授权的机器上使用。Cookie 等同于登录凭据，输出含敏感信息，不要把值写入日志、代码或对外发送。**

## 前置条件

- macOS + Node.js ≥ 22.18（`node src/cli.ts` 直接运行 TypeScript，无需安装依赖）
- 首次读取 Chromium 系浏览器（Chrome/Edge/Brave/Arc…）时，macOS 会弹出**钥匙串授权对话框**——必须请用户点击"始终允许"，否则取不到解密密钥（超时 30 秒后自动跳过，不影响其他浏览器）
- Safari 数据受 macOS 保护：需在 系统设置 → 隐私与安全性 → 完全磁盘访问权限 中给宿主终端 App 授权

## 用法

所有命令在 skill 目录下执行：

```bash
# 列出检测到的浏览器、profile 和 Cookie 数量（不触发钥匙串弹窗）
node src/cli.ts list

# 只统计匹配的条数（不解密、不触发钥匙串弹窗）——先用这个探路
node src/cli.ts cookies --browser chrome --domain github.com --count

# 取某个域名的 Cookie，输出为可直接用于 HTTP 请求的 Cookie 头
node src/cli.ts cookies --browser chrome --domain github.com --format header

# JSON 格式（默认），带名称过滤、含过期条目、脱敏
node src/cli.ts cookies --browser chrome --domain example.com --name session --format json
node src/cli.ts cookies --browser all --domain example.com --expired --redact

# Netscape 格式，可直接喂给 curl
node src/cli.ts cookies --browser chrome --domain example.com --format netscape > /tmp/cookies.txt
curl -b /tmp/cookies.txt https://example.com/api/me
```

选项：

| 选项 | 说明 |
|---|---|
| `--browser <key\|all>` | chrome / edge / brave / arc / opera / vivaldi / chromium / firefox / safari / all（默认 all） |
| `--domain <host>` | 按域名后缀匹配，可重复（多值 OR） |
| `--name <name>` | 精确匹配 Cookie 名，可重复 |
| `--profile <name>` | 只读指定 profile 目录（如 `Default`、`Profile 1`） |
| `--format <type>` | `json`（默认）/ `header` / `netscape` |
| `--expired` | 包含已过期条目（默认过滤） |
| `--redact` | 脱敏：值替换为 `redacted(len=N)`，适合只看结构 |
| `--limit <n>` | 每个 profile 最多输出 n 条，按创建时间倒序（默认 1000） |
| `--count` | 只输出条数；不解密、绝不触发钥匙串弹窗 |

## 推荐工作流

1. 先 `list` 确认浏览器与 profile；
2. 再 `cookies --count --domain <目标>` 确认有货且不需要弹窗；
3. 确认用户知情后，用 `--format header` 取值（此时才可能弹钥匙串对话框，请用户点"始终允许"）；
4. 用完即弃，不要持久化 Cookie 值。

## 实现原理（借鉴 HackBrowserData 的读取链路）

- **Chromium 系**：Cookie 存于 `<profile>/Network/Cookies`（SQLite，浏览器运行时被锁，先复制到临时目录再读）。`encrypted_value` 用 v10 前缀的 AES-128-CBC 加密：密钥 = PBKDF2-HMAC-SHA1(钥匙串 "Safe Storage" 条目, "saltysalt", 1003 轮, 16 字节)，IV 为 16 个 `0x20`；钥匙串条目通过 `security find-generic-password -wa <浏览器名>` 读取。Chrome 130+ 解密后明文前 32 字节是 `SHA256(host_key)`，需剥离。
- **Firefox**：`Profiles/*/cookies.sqlite` 明文存储，直接读 `moz_cookies`。
- **Safari**：`Cookies.binarycookies` 二进制格式，自实现解析器（无解密，但需要完全磁盘访问权限）。

零运行时依赖：只用 Node 内置模块（`node:sqlite`、`node:crypto`、`node:child_process`）。测试：`npm install && npm test`（24 个用例）。
