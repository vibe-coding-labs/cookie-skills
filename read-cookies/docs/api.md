# read-cookies 本地 HTTP API

Daemon 让任何语言（以及 Agent 本身）复用本机浏览器 Cookie 发请求，而 **Cookie 值永远不会出现在响应里**——Cookie 只在 daemon 进程内部注入到出站请求中。

```
Agent ──(传 URL/方法/请求体)──▶ read-cookies daemon ──(注入 Cookie)──▶ 目标网站
Agent ◀──(只有响应)────────────  daemon ◀──────────────────────────────┘
```

## 启动与鉴权

```bash
cd read-cookies
node src/cli.ts serve            # 默认 127.0.0.1:7666，后台运行加 nohup ... &
# 输出:
#   read-cookies daemon listening on http://127.0.0.1:7666
#   bearer token file: /Users/<you>/.read-cookies/token
```

- 只监听 `127.0.0.1`，不对外网开放
- 除 `/health` 外都要求 `Authorization: Bearer <token>`，token 在 `~/.read-cookies/token`（0600，首次自动生成；`--rotate-token` 换新）
- 所有端点**只收发 JSON**

## 端点

### GET /health

就绪探测，无需鉴权。`{"ok": true, "service": "read-cookies", "version": 1}`

### POST /v1/request

代理一次 HTTP 请求，自动注入与目标域名匹配的本机浏览器 Cookie，只返回响应。

请求体（JSON）：

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `url` | string | 必填 | 目标 URL（http/https） |
| `method` | string | `GET` | 任意 HTTP 动词：GET/POST/PUT/PATCH/DELETE/HEAD，WebDAV 的 PROPFIND/MKCOL 等也原样透传 |
| `headers` | object | `{}` | 附加请求头（`cookie`/`host`/`content-length` 会被忽略；`authorization` 跨域重定向时自动丢弃） |
| `headersList` | [string,string][] | - | 请求头的**数组对**表示：保序、可重复（同名多次出现），与 `headers` 合并 |
| `params` | object 或 [string,string][] | - | 追加到 URL 的查询参数（自动 URL 编码；与 `url` 里已有的 query 合并；重定向目标不再追加） |
| `body` | string\|null | `null` | 文本请求体（JSON / 表单 / XML / GraphQL …） |
| `bodyBase64` | string\|null | `null` | **二进制**请求体（文件上传、protobuf、multipart）的 base64；与 `body` 同时给出时优先生效 |
| `browser` | string | `"all"` | Cookie 来源：`chrome`/`firefox`/… 或 `all` |
| `profiles` | string[] | `[]` | profile 目录过滤（如 `["Default"]`） |
| `includeExpired` | boolean | `false` | 是否注入已过期 Cookie |
| `followRedirects` | boolean | `false` | 跟随 3xx；每一跳按新域名重新匹配注入 |
| `maxRedirects` | number | `5` | 重定向上限 |
| `timeoutMs` | number | `30000` | 单次请求超时 |

响应（JSON，**注意没有任何 Cookie 名/值**）：

| 字段 | 说明 |
|---|---|
| `status` / `statusText` / `headers` | 上游响应状态与头（`set-cookie` 已剥离） |
| `setCookieCount` | 上游试图设置的 Cookie 数（值被丢弃） |
| `contentType` / `bytes` | 响应类型与大小 |
| `body` | 文本类响应的 UTF-8 内容（二进制时为 `null`，超过 1 MiB 截断并标记 `truncated`） |
| `bodyBase64` | 小型二进制响应的 base64 内容 |
| `cookiesInjected` | 注入元数据：`[{browser, profile, host, count}]`（只有数量，没有名称/值） |
| `redirectChain` | 跟随的重定向 `[{status, location}]` |
| `elapsedMs` / `truncated` | 耗时与是否截断 |

**注入作用域（安全属性）**：只有当请求 URL 的 host 后缀匹配 Cookie 的域、且 secure Cookie 不发给 http 时才注入；重定向跨域时 `authorization` 头会被丢弃（与浏览器语义一致）。即使某个浏览器里存了 github.com 的 Cookie，请求别的域名也不会带上。

错误：请求体非法 → 400；目标请求失败（超时、DNS、重定向超限）→ 502 + `{"error": "..."}`；鉴权失败 → 401。

### 响应头语义

返回的 `headers` 描述的是**解压后**交给你的那份 body：上游的 `content-encoding`（gzip/br 等 fetch 已自动解压）与 `content-length`（指压缩尺寸）会被剥离，真实大小以 `bytes` 为准；`set-cookie` 同样被剥离，只留 `setCookieCount`。

### 已知限制

- daemon 请求体上限 10 MiB（`/v1/request` 的 JSON 本体）；响应内联超过 1 MiB 会截断（`truncated: true`），大文件走 `saveTo`/CLI `--output` 落盘
- 出站代理：暂不支持 `HTTP_PROXY`/`HTTPS_PROXY` 环境变量，请求从本机直连目标

### POST /v1/cookies/count

只统计，不解密、不触发钥匙串弹窗、不返回任何名称/值。

请求体：`{"browser": "chrome", "domain": "github.com"}`（均可省略）。
响应：`{"total": 17, "browsers": [{"browser": "chrome", "count": 17}], "errors": []}`

## 各语言调用

### curl

见 [clients/curl.md](../clients/curl.md)。

### Python（标准库）

```python
from read_cookies_client import ReadCookiesClient   # clients/python/
client = ReadCookiesClient()
result = client.request({"url": "https://api.github.com/user"})
print(result["status"], result["body"])
```

### Node.js

```js
import { ReadCookiesClient } from "./read-cookies-client.mjs";   // clients/node/
const client = new ReadCookiesClient();
const result = await client.request({ url: "https://api.github.com/user" });
console.log(result.status, result.body);
```

### Go

```go
client, _ := NewClient()                                  // clients/go/readcookies.go
result, err := client.Request(map[string]any{"url": "https://api.github.com/user"})
```

### RESTful 全动词 / 文件上传 / 查询参数

```bash
# 表单查询参数（自动 URL 编码）+ JSON 体
curl -s -X POST $BASE/v1/request -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"url":"https://api.example.com/search","method":"POST","params":{"page":2,"tag":"web dev"},"body":"{\"k\":\"v\"}","headers":{"content-type":"application/json"}}'

# 二进制上传（multipart，bodyBase64 携带文件字节）
BASE64=$(base64 -i photo.jpg)
curl -s -X POST $BASE/v1/request -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d "{\"url\":\"https://api.example.com/upload\",\"method\":\"PUT\",\"bodyBase64\":\"$BASE64\",\"headers\":{\"content-type\":\"multipart/form-data; boundary=X\"}}"

# DELETE 带 body、WebDAV 动词，同样直接透传
curl -s -X POST $BASE/v1/request -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"url":"https://api.example.com/items/7","method":"DELETE","body":"{\"reason\":\"cleanup\"}"}'
```

### 其他任意语言

就是普通 HTTP：`POST http://127.0.0.1:7666/v1/request`，两个头（`authorization: Bearer <token>`、`content-type: application/json`），一个 JSON 体 `{"url": "..."}`。照着上表字段拼即可——Java/Ruby/Rust/PHP 等任何能发 HTTP 的运行时都适用，无需安装任何依赖。

## 设计说明

- **为什么默认不提供"取 Cookie 值"的端点**：Agent 拿 Cookie 几乎都是为了发请求；把注入和发送放进本工具，Cookie 就只存在于工具进程内存里，不进入 Agent 的上下文（也就不会进日志/会话记录）。确需导出值时（例如导入其他设备），用 CLI `cookies --format header/netscape`，并确保用户知情。
- **密钥**：Chromium 的解密密钥来自 macOS 钥匙串，daemon 首次代取时系统会弹授权框，用户点一次"始终允许"后缓存，后续请求不再弹。
