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
| `scrubSecrets` | boolean | `true` | 回显脱敏开关（**调用方决定**）：`false` 返回字节级原样响应（审计记 `scrub=off`）；域名作用域注入不受影响。策略为 `scrubRequired=true`（`policy scrub-required on`）时传 `false` 会得到 `403` + 统一拒绝文案（审计记 `policy_deny`），三个入口一致 |
| `detectSecretPatterns` | boolean | `false` | 形态检测（**调用方决定**）：额外扫描工具未注入但响应中出现的凭证形态（当前：紧凑 JWT/JWS 三段 base64url），命中替换 `[REDACTED:jwt-like]`；形态匹配可能误伤，默认关 |
| `retries` | number | `0` | 传输层失败重试次数（仅 GET/HEAD/OPTIONS，0–5；HTTP 错误状态码**从不**重试） |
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
| `redactedOccurrences` | 本次响应中被脱敏擦除的凭证字面值出现次数（见下） |

**注入作用域（安全属性）**：只有当请求 URL 的 host 后缀匹配 Cookie 的域、且 secure Cookie 不发给 http 时才注入；重定向跨域时 `authorization` 头会被丢弃（与浏览器语义一致）。即使某个浏览器里存了 github.com 的 Cookie，请求别的域名也不会带上。

**策略作用域（v3）**：域名之外还可按**路径**限定——`policy route add <pattern> <allow|deny> --paths "/api/*"` 定义 host+path 路由（在 host 级 deny 之后、token scope 之前判定）；作用域 token 可带 `--paths "/api/*"` 路径白名单；`policy.json` 保存后**热重载**（约 2 秒内生效，reload 写入审计），无需重启 daemon。

**回显脱敏（默认开启，调用方可按请求关闭）**：本请求注入过的每个 Cookie 值与 localStorage 凭证都会在进程内登记；响应体（含 base64 的三种字节对齐）、响应头值、重定向 `Location`、最终 `url` 默认在返回前做字面值扫描，命中替换为 `[REDACTED:cookie-value]` / `[REDACTED:credential]`。默认把工具指向 httpbin 之类的 echo 端点，Agent 拿到的是脱敏后的响应；若流程确实需要原样字节（如目标合法回显），传 `scrubSecrets:false` 即可拿到未修改响应——该决定会写进审计（`scrub=off`），域名作用域注入不受影响。每次命中计数写入审计（`redactions` 字段）。<8 字节的值不做自由文本扫描（避免误伤），仍受域名作用域保护。

**组织级强制脱敏（`policy scrub-required on`）**：策略字段 `scrubRequired=true` 时，上面的按请求退出被整体关闭——`scrubSecrets:false` 在 daemon `/v1/request` 返回 `403` + `SCRUB_REQUIRED_MESSAGE`（`policy denied: response scrubbing is mandatory (scrubRequired=true) — scrubSecrets:false / --no-scrub is refused; use the scrubbed response or ask the user to run \`policy scrub-required off\``），CLI `send`/`check` 以 exit 2 拒绝，MCP `cookies_proxy_request` 返回同样的工具错误；每次拒绝写 `policy_deny`（detail `scrubRequired=true: response scrubbing is mandatory (scrub=off refused)`），开关本身写 `policy_change`。默认 off（逐请求退出照旧可用、照旧审计为 `scrub=off`）。详见 [security.md](security.md) invariant 2。

错误：请求体非法 → 400；目标请求失败（超时、DNS、重定向超限）→ 502 + `{"error": "..."}`；鉴权失败 → 401；**策略拒绝 / token 预算耗尽 → 403**；**超过 token 限速 → 429**；**超过并发上限 → 503 busy**。另：请求头值含 CR/LF/NUL → 400（头注入防护）；https→http 重定向降级被无条件拦截（502，凭证绝不走明文）。

`GET /health`（免鉴权）返回 `{ok, service, version, uptimeSec, requestsServed, inFlight}`——无敏感信息，可用于监控。

### GET /v1/metrics（仅 admin token）

Prometheus 文本格式（默认）或 `?format=json` 的 JSON 快照：请求总数/状态类分布、策略拒绝、限速、预算耗尽、脱敏次数、注入 Cookie 数、延迟分位（count/avg/p50/p95/max，近 1024 次窗口）。**无主机、无 URL、无 token 名**——运维形态可观测，业务细节不可见。scoped token 一律 403。

`serve` 的 stderr 日志支持结构化格式：`READ_COOKIES_LOG_FORMAT=json` 时每行一个 JSON 对象（ts/level/event/reqId/status/durationMs 等），默认保持人类可读单行。`serve --store <name>`（可重复）把命名便携库并入注入池（30s TTL 缓存，逐跳仍按域名作用域过滤）。

### 域名策略与 Token 作用域

daemon 启动时读取 `~/.read-cookies/policy.json`（缺失 = 放行一切，按需收紧）：

```json
{
  "version": 1,
  "default": "allow",
  "deny": ["*.bank.com", "gov.cn"],
  "allow": ["github.com"],
  "tokens": [
    { "name": "ci", "tokenHash": "<sha256>", "domains": ["github.com"] }
  ]
}
```

- 判定顺序：显式 deny > token 作用域 > 显式 allow > default；
- 管理 token（token 文件）全量访问；`policy token add` 签发的**作用域 token** 只能访问其域名清单，且调 `/v1/cookies/count` 必须带 `domain`；
- **Cookie 数量控制**：token 签发时可带 `--max-cookies <k>`（单次请求最多注入 k 条，超出= `403 cookie_cap`，绝不静默截断）与 `--cookie-names a,b`（名单外的一律不注入）；`policy defaults set/show/clear` 设置全策略兜底值，token 未显式设置时继承；
- **Agent 默认关闭姿势**：`policy admin-proxy off`（policy 字段 `adminCanProxy=false`）后管理 token 不能再调 `/v1/request`、`/v1/check`（403），只剩治理面（policy/audit/report/metrics/count）——Agent 必须持有显式签发的作用域 token；`policy lockdown` 一步到位（default=deny + admin-proxy off）；
- **授权流（凭证带 TTL）**：`authorize request <agent> --domains a,b`（Agent 跑，只登记 pending，无权限）→ `authorize approve <agent> --days 7|30`（用户跑，签发有有效期的凭证，明文写入 `~/.read-cookies/agents/<agent>.token` 0600）。有效期内重复 request 直接返回 valid（无需再授权）；过期后 daemon 对该 token 返回 403（reason 含 expired），必须重新 approve（新凭证替换旧凭证，旧明文立即失效）；`authorize revoke <agent>` 随时吊销；`authorize status [<agent>]` 查看有效期余量；`authorize prune` 清理策略中的过期凭证。approve 在 TTY 下先打印授予摘要并要求键入 yes 确认（非交互会话必须显式 `--yes`）；`--code <id>` 与 pending 请求的申请码比对，不匹配即拒绝——不会批错请求；
- **仅回环监听（硬约束）**：daemon 只接受 127.0.0.1 / localhost / ::1，其余 host 启动即抛错；listen 完成后二次校验实际绑定地址，非回环立即关闭退出——不存在暴露到局域网的配置路径；
- `policy token add` 还支持 `--max-requests`（总量预算，403 budget_exhausted）、`--rate-limit`（每分钟限速，429）、`--expires-in`（过期）、`policy token rotate`（轮换）；
- CLI 管理：`policy show | set-default | allow | deny | remove | token add/list/remove`；
- 401 = 未认证（未知 token），403 = 已认证但被策略拒绝。

### 审计日志

`~/.read-cookies/audit.log`（JSONL，5MB 轮转保留一代，0600）：每次凭证触碰记录时间、token 指纹（sha256 前 12 位）、token 名、**host + 路径（query 强制剥除）**、注入 Cookie 数、状态。绝不记录 Cookie 名/值。CLI：`audit show [--limit N] | audit clear`；`READ_COOKIES_DISABLE_AUDIT=1` 可关闭（不建议）。

**存储运维**：`storage status`（布局+大小+manifest）、`storage verify`（审计链校验、全部 JSON 可解析且语义加载正常、文件权限 0600 检查——权限问题记为 warning，数据问题记为 error 并以退出码 1 标记）、`storage backup --keep <n>`（默认保留 5 份，写入 storage_backup 审计事件）、`storage backups`、`storage restore <名> --confirm`（增量覆盖：备份之后新建的文件保留）。

**DuckDB 分析副本（可选）**：`audit sync` 把 JSONL 审计镜像进 workspace 的 `audit.duckdb`（`@duckdb/node-api` 为可选依赖，未安装时 JSONL 照常工作并提示安装方式；哈希为主键，重复同步幂等）；`audit stats --by event|host|method|status [--since <ISO|24h>]` 优先走 DuckDB SQL 聚合（`source: "duckdb"`），无库时回落 JSONL 内存聚合（`source: "jsonl"`）；`storage status` 展示 workspace 布局。

**覆盖范围（全量）**：授权 token 的申请（`authorize_request`：agent、申请域名、申请码——即使用户最终没批准也有记录）、授予/吊销/清理（`authorize_grant/authorize_revoke/authorize_prune`）、每次 Cookie 读取（`cookie_read`：browser、域名过滤、数量、countOnly，值永不落盘）、每次代理请求（daemon 的 `request` 与 CLI `send`/`check` 同格式，CLI 直连以 `tokenFp=local-cli` 标记）、localStorage key 列举（`keys_read`）、count（`count`：域名+数量）、拒绝类（`policy_deny`/`rate_limited`/`budget_exhausted`/`cookie_cap`）、导出与 reveal（`cookie-export`/`export`/`import`）、快照（`snapshot-save`）。

**防篡改哈希链**：每条记录携带 `prev`（上一条哈希）与 `hash`（sha256），`audit verify` 从旧到新走链校验，任何中间记录被修改/删除/插入都会报出首个断链行号；链尾按每次写入重新探测，多个进程交错追加不会分叉，旧版本的无哈希记录作为链起点容忍。

**签名锚点与外部见证**：哈希链只能发现中间被改，整份日志「截断后全部重算」仍然自洽。`audit anchor sign` 用 workspace 里的 HMAC-SHA256 key（`audit-anchor.key`，0600，32 字节随机，**只打印 12-hex 指纹**）对链头 `head`、签名位置 `tail`、记录数 `count` 签名，写入 `audit-anchor.json`；`audit anchor status` 给出 signed/signedAt/head/tail/count/keyPresent/keyFingerprint/chain/witness；`audit anchor export <file>` 导出 0600 witness（只有 `version/exportedAt/head/tail/count`，**不含任何审计记录**），`audit anchor compare <file>` 离线核对，`audit anchor import <file>` 存入 `audit-witness.json` 让每次 verify 自动交叉核对。`audit verify` 返回 `ok = chain.ok && anchor.ok`，anchor 状态：`unsigned`（尚未签名，不算失败）/`count-short`/`head-mismatch`/`tail-mismatch`/`sig-mismatch`/`key-missing`/`key-replaced`/`anchor-corrupt`；witness 状态：`ok`/`count-mismatch`/`head-mismatch`/`tail-mismatch`/`witness-corrupt`。

**审计报告**：`audit report`（CLI）与 `GET /v1/audit/report`（daemon，admin token）把过滤后的审计历史渲染成运营汇总——事件/状态类分布、Top 主机、token 使用、小时级时间线（>72 桶自动降为 6h/天粒度）、scrub 关闭清单与 5xx 明细；`--format text` 输出 Markdown，默认/`--format json` 输出同构 JSON。报告只含审计层已有字段，结构上不可能泄漏 Cookie 名/值。

**组合条件查询**：`audit query` 按任意条件组合过滤并统计/导出：

```bash
node src/cli.ts audit query --status 5xx --since 24h                 # 近 24h 的 5xx
node src/cli.ts audit query --method POST --host api.github.com --group-by tokenName
node src/cli.ts audit query --redactions-min 1 --detail timeout --export out.csv
```

条件（全部 AND）：`--event`、`--host`、`--token-name`、`--since/--until`（ISO 或 `30s/10m/2h/1d` 相对值）、`--method`（大小写不敏感）、`--status`（`4xx` 状态类或精确状态码）、`--redactions-min`、`--detail`（子串，大小写不敏感）、`--limit`（取最近 N 条）。`--group-by event|host|tokenName|method|status` 输出分组计数；`--export <file>` 导出 RFC 风格 CSV（0600，只含审计已脱敏字段）。

### GET /v1/audit/query（admin）

与 `audit query` 相同的过滤语义，查询串传参：`event/host/tokenName/since/until/method/statusClass/statusMin/statusMax/redactionsMin/detailContains/limit`。返回 `{count, filter, events}`；非数字的数值参数返回 400。scoped token 一律 403——跨 token 的审计可见性正是作用域规则要挡住的东西。

### GET /v1/audit/report（admin）

返回 `buildReport` 的 JSON 报告（totals/topHosts/tokenUsage/timeline/scrubDisabled/errors/window）。

### POST /v1/policy/explain（admin）

策略判定 dry-run 追踪。请求体 `{host（必填）, path?, tokenName?, asAdmin?}`；`tokenName` 按存储的 token 名追踪（无需明文），`asAdmin` 模拟管理 token。返回逐步 trace（deny-rules → routes → token-scope/domains/paths → allow-rules → default）与最终判定。未知 token 名 404，缺 host 400，scoped token 403。

### 响应头语义

返回的 `headers` 描述的是**解压后**交给你的那份 body：上游的 `content-encoding`（gzip/br 等 fetch 已自动解压）与 `content-length`（指压缩尺寸）会被剥离，真实大小以 `bytes` 为准；`set-cookie` 同样被剥离，只留 `setCookieCount`。

### 已知限制

- daemon 请求体上限 10 MiB（`/v1/request` 的 JSON 本体）；响应内联超过 1 MiB 会截断（`truncated: true`），大文件走 `saveTo`/CLI `--output` 落盘——落盘内容是**脱敏后**的响应（响应体按文本/二进制规则 scrub，响应头与 url 同样 scrub），`saved` 字段说明落盘结果；需要字节级原样时显式 `scrubSecrets:false`（`--no-scrub`，审计记 `scrub=off`）
- 出站代理：暂不支持 `HTTP_PROXY`/`HTTPS_PROXY` 环境变量，请求从本机直连目标

### POST /v1/check

会话健康检查：代理一次轻量请求并按显式规则判定登录态，返回**三态**结果（true/false/null），不携带响应体原文。

请求体：`{url（必填）, browser?, profiles?, expectStatus?=200, indicators?: string[], notIndicators?: string[], followRedirects?=true}`

响应：`{url, finalUrl, httpStatus, redirects, loggedIn, matched, failed, facts:{contentType, setCookieCount, bytes, cookiesInjected, errors}}`

无规则时 `loggedIn` 为 null（工具拒绝猜测登录态）。响应体已强制脱敏。

### POST /v1/cookies/count

只统计，不解密、不触发钥匙串弹窗、不返回任何名称/值。

请求体：`{"browser": "chrome", "domain": "github.com"}`（均可省略）。
响应：`{"total": 17, "browsers": [{"browser": "chrome", "count": 17}], "errors": []}`

## 各语言调用

### curl

见 [sdk/curl.md](../sdk/curl.md)。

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
