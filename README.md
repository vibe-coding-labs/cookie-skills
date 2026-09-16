# cookie-skills

面向 AI Agent 的技能（Skills）仓库。当前包含：

## read-cookies — 读取本机浏览器 Cookie

TypeScript 编写的 Agent 技能：读取这台 Mac 上各浏览器保存的 Cookie（含解密），让 Agent 能在获得授权的前提下复用本机登录态——例如带凭据重放 API 请求、检查登录状态。

**支持浏览器**：Chrome / Chrome Beta / Edge / Brave / Chromium / Arc / Opera / OperaGX / Vivaldi / Yandex / CocCoc（Chromium 系，解密）、Firefox（明文）、Safari（binarycookies 解析）。

**零运行时依赖**：仅用 Node ≥ 22.18 内置能力（`node:sqlite` / `node:crypto`），`node src/cli.ts` 直接运行，无需 `npm install`。

快速上手见 [read-cookies/SKILL.md](read-cookies/SKILL.md)。

### 一眼看懂

```bash
cd read-cookies
node src/cli.ts list                                                # 探测浏览器与数量
node src/cli.ts cookies --browser chrome --domain github.com --count # 计数（不解密）
node src/cli.ts cookies --browser chrome --domain github.com --format header  # 取 Cookie 头
```

### 安全边界

- Cookie 等同登录凭据：只在你拥有/获得明确授权的机器上使用，遵守当地法律；不要把解密结果写入日志或对外传输（提供 `--redact` 脱敏模式）。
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
npm test           # node --test（24 个用例：crypto 回环、时间戳、binarycookies 编解码、Chromium 全链路集成）
```

## License

Apache-2.0
