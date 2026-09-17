# read-cookies SDK — Bash

用 Bash 调用本机 read-cookies daemon，复用浏览器登录态发请求。**Cookie 只在 daemon 内注入，不会出现在调用方拿到的响应里。**

- 传输方式：curl 子进程（macOS 自带 curl）
- 依赖：零（仅标准库 + macOS 自带 curl）
- 状态：✅ 已在真实 daemon 上运行验证
- 完整 API 契约：[docs/api.md](../../docs/api.md)（本页是 Bash 速查）

## 前置条件

1. 启动 daemon（在 skill 目录）：

```bash
node src/cli.ts serve        # 127.0.0.1:7666，token 自动写入 ~/.read-cookies/token
```

2. 客户端按以下顺序取 token：`READ_COOKIES_TOKEN` 环境变量 → `READ_COOKIES_TOKEN_FILE` → `~/.read-cookies/token`。daemon 地址可用 `READ_COOKIES_BASE_URL` 覆盖（个别客户端见文件头注释）。

3. 首次解密 Chromium 系浏览器 Cookie 时屏幕会弹**钥匙串授权框**，请点"始终允许"（之后缓存，不再弹）。

## 快速开始

```bash
TOKEN=$(cat ~/.read-cookies/token)
BASE=http://127.0.0.1:7666

# 代理请求（Cookie 在 daemon 侧注入，只返回响应）
curl -s -X POST $BASE/v1/request -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" --data-binary '{"url":"https://api.github.com/user"}'

# 只查数量
curl -s -X POST $BASE/v1/cookies/count -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" --data-binary '{"browser":"chrome"}'
```

## API

- **request(spec)** → `POST /v1/request`：代理一次 HTTP 请求，自动注入与目标域名匹配的本机浏览器 Cookie，返回仅含响应（status/headers/body/cookiesInjected 元数据）。
- **count(spec)** → `POST /v1/cookies/count`：只返回 Cookie 数量（不解密、不弹钥匙串、无名称/值）。

### request 的 spec 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `url` | string | **必填**，目标 URL（http/https） |
| `method` | string | 任意动词（GET/POST/PUT/PATCH/DELETE/HEAD、WebDAV 均可），默认 GET |
| `headers` | object | 附加请求头（`cookie`/`host`/`content-length` 由工具接管） |
| `headersList` | [string,string][] | 保序可重复的请求头数组形式 |
| `params` | object / 数组对 | 追加到 URL 的查询参数（自动编码） |
| `body` | string | 文本请求体 |
| `bodyBase64` | string | 二进制请求体（与 `body` 同时给出时优先） |
| `browser` | string | Cookie 来源：chrome/edge/brave/arc/opera/vivaldi/chromium/firefox/safari 或 all（默认） |
| `profiles` | string[] | profile 目录过滤（如 ["Default"]） |
| `includeExpired` | boolean | 是否注入已过期 Cookie（默认否） |
| `followRedirects` | boolean | 跟随重定向并逐跳重新注入（默认 false，3xx 原样返回） |
| `maxRedirects` / `timeoutMs` | number | 重定向上限（5）/ 超时（30000） |

## 安全说明

- Cookie 值只存在于 daemon 进程内存：注入按域名严格作用域（host-only 不发子域、secure 不发 http），重定向逐跳重注入，跨域丢弃 `authorization`；
- 上游 `Set-Cookie` 被剥离（只报数量）；任何接口都不返回 Cookie 名/值；
- daemon 只监听 127.0.0.1，所有业务接口需要 Bearer token。

## curl 等价示例

任何语言拿到 token 后都可以先用 curl 验证 daemon 行为，再对照调试自己的客户端：

```bash
BASE=http://127.0.0.1:7666
TOKEN=$(cat ~/.read-cookies/token)

# 代理请求（Cookie 在 daemon 内注入，响应里没有 Cookie）
curl -s -X POST $BASE/v1/request   -H "authorization: Bearer $TOKEN"   -H "content-type: application/json"   -d '{"url":"https://api.github.com/user"}'

# 只查数量（不解密、不触发钥匙串）
curl -s -X POST $BASE/v1/cookies/count   -H "authorization: Bearer $TOKEN"   -H "content-type: application/json"   -d '{"browser":"chrome","domain":"github.com"}'
```

## 错误码

| 状态码 | 含义 | 常见原因与处理 |
|---|---|---|
| 400 | 请求体非法 | JSON 解析失败、缺 `url`、请求头值含 CR/LF（头注入防护） |
| 401 | 鉴权失败 | token 缺失/错误——对齐 `READ_COOKIES_TOKEN*` 与 daemon 的 token 文件 |
| 403 | 策略拒绝 / 预算耗尽 | `policy.json` 不允许该域名；作用域 token 超出 `--domains` 范围；`--max-requests` 预算用完（`usage.json`） |
| 404 | 路由不存在 | 检查方法与路径（只有 /health、/v1/request、/v1/cookies/count、/v1/check、/v1/metrics） |
| 429 | 限速 | 该 token 的 `--rate-limit`（次/分钟）超了，等窗口滑过 |
| 502 | 上游失败 | 目标不可达、超时、重定向超限、**https→http 降级被拦截** |
| 503 | busy | daemon 并发上限（默认 8）已满，稍后重试 |

## 排错

| 现象 | 处理 |
|---|---|
| 401 missing bearer token | daemon 启动时打印的 token 文件与客户端读取的不一致，检查 `READ_COOKIES_TOKEN*` 环境变量 |
| 502 + timeout | 目标站点不可达，或钥匙串弹窗 30 秒未点（先单独跑一次 `node src/cli.ts cookies --browser chrome --count` 触发授权） |
| cookiesInjected 为空 | 该域名在所选浏览器无有效 Cookie；用 `count` 端点确认 |
| Safari 没有数据 | 给宿主终端"完全磁盘访问权限" |
