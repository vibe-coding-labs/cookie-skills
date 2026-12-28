/**
 * All the copy on the site, in one place.
 *
 * Every claim about enforcement maps to a numbered invariant in
 * read-cookies/docs/security.md — the `source` field names the section so
 * a reader can check the document (and its tests) directly instead of taking
 * marketing copy on faith.
 */

/**
 * Public URL of this site. Source of truth for the deploy: T4 wires GitHub
 * Pages to this repo (site lives under /cookie-skills/ on the org's Pages
 * domain); keep server-url.txt in the repo root in sync with this value.
 */
export const WEBSITE_URL = "https://vibe-coding-labs.github.io/cookie-skills/";

/** Canonical published URL, shown in the footer so the page states where it lives. */
export const WEBSITE_LABEL = "vibe-coding-labs.github.io/cookie-skills";

/** Where the site itself lives in the repo (GitHub pages deploys from here). */
export const WEBSITE_SOURCE = "https://github.com/vibe-coding-labs/cookie-skills/tree/main/website";

export interface CompliancePoint {
  key: string;
  /** AntDesign icon component name (resolved in the component, tree-shakeable) */
  icon: string;
  title: string;
  /** what the tool enforces, stated in one sentence */
  claim: string;
  /** how it is enforced — the mechanism, not the promise */
  mechanism: string[];
  /** docs/security.md section this point comes from */
  source: string;
  /** test files that prove it */
  tests: string;
}

export interface ProblemState {
  title: string;
  body: string;
  /** the failure a person or agent actually experiences */
  symptom: string;
}

export const PROBLEMS: ProblemState[] = [
  {
    title: "把 Cookie 贴进提示词",
    body: "为了让 AI 帮你看后台、调接口，只能把整段 Cookie 复制给它。它进了对话历史、日志、模型厂商的训练通道，也进了下一次上下文。",
    symptom: "一次粘贴，等于把登录态交给了不可撤销的地方。",
  },
  {
    title: "让 AI 自己读浏览器数据库",
    body: "更省事的做法是给 AI 一个能读 Chrome / Firefox 数据库的脚本。它读到的不只是登录态，而是你所有站点的全部会话。",
    symptom: "权限一旦给出，无法按域名、按时长收回。",
  },
  {
    title: "调试接口把 Cookie 原样回显",
    body: "很多 echo / debug 接口会把收到的 Cookie 原样返回。代理层如果把响应全给模型看，Cookie 就从响应里漏回来了。",
    symptom: "注入路径本身没问题，漏在了返回值上。",
  },
  {
    title: "API Key 混在 Cookie 里",
    body: "不少后台把 Bearer token 存在 localStorage 或 Cookie。按「读 Cookie」思路做的工具，往往顺手把这些凭据也一起交了出去。",
    symptom: "想给一个域名的会话，最后交出了全部凭据。",
  },
];

export const COMPLIANCE: CompliancePoint[] = [
  {
    key: "scope",
    icon: "LineChartOutlined",
    title: "域名作用域：值只去该去的地方",
    claim: "Cookie 只会被附加到域名后缀匹配、路径匹配、且协议允许的请求上；重定向的每一跳都重新判定。",
    mechanism: [
      "RFC 6265 语义，且更严格：host-only Cookie 不会发往子域名。",
      "secure Cookie 不经过明文 http；路径不匹配就不附加。",
      "重定向的每个 hop 重新取 Cookie、重新判定；跨域跳转时会丢弃调用方自带的 authorization 头。",
      "这一步在 gatherer 之后执行 —— 即使 gatherer 有 bug，也无法把值送错域名。",
    ],
    source: "docs/security.md §1",
    tests: "test/redact.test.ts、test/platform*.test.ts 中的跨域/重定向用例",
  },
  {
    key: "scrub",
    icon: "FilterOutlined",
    title: "响应脱敏：回来的路上逐字消掉",
    claim: "每个请求注入的每个凭据值都在进程内登记；响应到达 AI 之前，正文、Base64、响应头、重定向地址都会被扫描并替换。",
    mechanism: [
      "文本正文（JSON / HTML / 纯文本）逐字匹配注入过的值。",
      "Base64 正文按三种字节对齐分别扫描；命中替换为 REDACTED 的 Base64，保证字段仍可解码。",
      "所有响应头的值、重定向链的 Location、最终上报 URL 同样扫描。",
      "命中改写为 [REDACTED:cookie-value] / [REDACTED:credential]，计数写进审计；默认开启。",
      "确有需要时可逐请求关闭（scrubSecrets:false / --no-scrub），但这次选择一定被审计记为 scrub=off。",
      "组织级强制：policy scrubRequired=true 时，上述关闭请求在 daemon、CLI、MCP 三个入口一律被拒绝。",
    ],
    source: "docs/security.md §2",
    tests: "test/redact.test.ts（正文/头/重定向/URL、base64 对齐、短值阈值、按请求关闭）、test/platform20.test.ts（组织级强制）",
  },
  {
    key: "no-leak-endpoints",
    icon: "ApiOutlined",
    title: "没有端点会返回凭据材料",
    claim: "/v1/request、/v1/check、/v1/cookies/count、list、keys 都不返回 Cookie 名字或值；check 的判定不由响应内容决定。",
    mechanism: [
      "对外接口只给「状态 + 计数 + 脱敏后的响应」，没有任何路径把存储里的值序列化给调用方。",
      "keys 只列 localStorage 的键名，不列值。",
      "check 对响应体先做脱敏，再返回三态判定 —— 登录端点回显的新 token 不会漏出去。",
    ],
    source: "docs/security.md §3",
    tests: "test/platform15.test.ts、test/platform19.test.ts",
  },
  {
    key: "export-gate",
    icon: "LockOutlined",
    title: "明文导出是需要人确认的动作",
    claim: "cookies 默认把每个值打码为 redacted(len=N)；--reveal 在终端里必须由人输入 yes 才执行，非交互会话直接拒绝。",
    mechanism: [
      "TTY 中输入 yes/y 才打印明文；管道、CI、agent shell 一律 exit 2。",
      "同一道闸门也管 keys --reveal 与未加密的 export。",
      "确认过的 --reveal 写 cookie-export 审计事件（浏览器、域名、数量、格式，不含值），并在 stderr 打明文告警。",
    ],
    source: "docs/security.md §4、§4b",
    tests: "test/platform17.test.ts（含真实 PTY）、test/platform18.test.ts",
  },
  {
    key: "entry-points",
    icon: "BranchesOutlined",
    title: "三个入口，同一套策略",
    claim: "daemon、CLI、MCP 都走同一个 evaluate() 与同一份审计，AI 不能挑一个更松的入口来绕过。",
    mechanism: [
      "daemon：bearer token（admin 或 scoped），adminCanProxy → token 的 maxCookies / cookieNames，每一跳重新判定。",
      "CLI send / check：经 gateLocalRequest 走同一 evaluate()，匿名本地调用记为 local-cli。",
      "MCP stdio：没有 bearer token，因此持有 admin 身份 —— lockdown（adminCanProxy=false）同样拦住它，只留只读的统计工具。",
      "scoped token 可以只给某个域名、某条路径、若干 Cookie 名、时限与次数上限。",
    ],
    source: "docs/security.md §4b",
    tests: "test/platform8.test.ts、test/platform19.test.ts、test/platform20.test.ts",
  },
  {
    key: "audit",
    icon: "SafetyCertificateOutlined",
    title: "全量审计，且能证明没被改",
    claim: "每一次读取、注入、拒绝、导出都落一条 JSONL；记录之间 sha256 链式相连，链头再用 HMAC 锚点签名。",
    mechanism: [
      "记录只有指纹、域名、路径、计数、脱敏次数、请求 id —— 不存名字与值，查询串在写入时被剥离。",
      "每条记录带 prev + hash = sha256(prev + 规范化记录)，audit verify 能定位被改、被插入、被挖洞的那一行。",
      "整段截断再重算哈希这类「自洽重建」由签名锚点识别：锚点签名链头/签定时链尾/计数，key 存于工作区（0600，只打印指纹）。",
      "audit anchor export 产出可离线比对的见证文件（只有链头/链尾/计数），不含任何审计记录；audit anchor compare / import 判定一致与否。",
      "storage verify 把链、锚点、导入的见证三件事一起核对。",
    ],
    source: "docs/security.md §5",
    tests: "test/platform2.test.ts、test/platform13.test.ts、test/platform14.test.ts、test/platform21.test.ts（锚点与见证）",
  },
  {
    key: "isolation",
    icon: "CloudServerOutlined",
    title: "只在本机回环上运行",
    claim: "daemon 只绑 127.0.0.1，这是硬不变式而不是默认值：任何非回环 host 在启动时就被拒绝。",
    mechanism: [
      "0.0.0.0、局域网 IP、:: 等地址在启动校验时直接报错退出。",
      "listen 之后再次核对实际绑定地址。",
      "没有任何配置路径能把 Cookie 注入暴露到本机之外。",
    ],
    source: "docs/security.md §6",
    tests: "test/server.test.ts 等启动校验用例",
  },
];

export interface FaqItem {
  q: string;
  a: string;
}

export const FAQ: FaqItem[] = [
  {
    q: "AI 真的完全接触不到 Cookie 值吗？",
    a: "在你的正常使用路径上接触不到：值在 read-cookies 进程内解密、被注入到请求里，响应里的值在返回给模型之前已被替换掉。唯一的例外是你在终端里亲手确认过的 --reveal / 明文 export —— 那是你自己明确要求的动作，而且会被审计。",
  },
  {
    q: "那 AI 怎么「使用」登录态？",
    a: "通过本机的 daemon（127.0.0.1）或 CLI/MCP 发起请求。模型给出 URL 和要调用的参数，read-cookies 负责取 Cookie、按作用域附加、发请求、脱敏响应再返回。模型看到的是接口返回的数据，不是凭据本身。",
  },
  {
    q: "这和把 Cookie 直接喂给模型有什么区别？",
    a: "提示词里的值会进对话历史、日志和后续上下文，而且无法按域名、按时长收回。read-cookies 的注入在进程边界内完成，作用域由策略约束，scoped token 还能限定域名、路径、Cookie 名、有效期和请求次数。",
  },
  {
    q: "如果 AI 被提示词注入了，让它去 echo 接口回显 Cookie 呢？",
    a: "响应脱敏默认开启：注入过的值出现在正文、响应头、重定向地址或 Base64 里都会被替换为 [REDACTED:...] 并计数。组织可以把 scrubRequired 打开，这时连逐请求关闭脱敏都会被三个入口一致拒绝。",
  },
  {
    q: "审计日志会不会自己把 Cookie 存起来？",
    a: "不会。审计层只接受指纹、域名、路径、计数与请求 id，名字和值从不写入，查询串在写入前被剥离。你可以自己用 audit show 检查任何一条记录。",
  },
  {
    q: "审计日志被改了能发现吗？",
    a: "局部修改、插入、中间删除都会被 sha256 链在 audit verify 里指出具体行号。整段截断后重算哈希这种自洽重建，则由 HMAC 锚点识别 —— 链头、链尾或计数对不上就会被报错；key 缺失或被替换同样报错而不是静默通过。",
  },
  {
    q: "它拦得住同用户权限的其他进程吗？",
    a: "不拦。AI 和你用的是同一个账户，它本可以直接读数据库或 keychain。read-cookies 降低的是「随手或被迫泄露」的成本并让行为可审计；要限制同权限软件，需要沙箱等互补措施。这一点文档里写得很直白，没有回避。",
  },
  {
    q: "支持哪些浏览器和平台？",
    a: "macOS 上的 Chromium 系（Chrome / Edge / Brave 等）、Firefox 与 Safari。Chromium 首次解密会弹 keychain 授权；Safari 需要给终端 App 完全磁盘访问权限。运行时零依赖，只要 Node ≥ 22.18。",
  },
  {
    q: "怎么把它接到我自己的 agent 里？",
    a: "三条路径任选：本机 daemon 的 /v1/request（任何语言），CLI 的 send/check，或 MCP stdio 工具（cookies_proxy_request / cookies_check / cookies_count）。仓库里的 SDK 覆盖 100 种语言客户端与调用样例。",
  },
];

/** The end-to-end flow, rendered as a step timeline. */
export const FLOW: Array<{ title: string; detail: string }> = [
  { title: "AI 给出请求", detail: "URL、方法、参数。它拿不到也不需要 Cookie 值。" },
  { title: "策略判定", detail: "域名、路径、token 限额、频率与预算；不通过就拒绝并审计。" },
  { title: "取 Cookie 并附加", detail: "在 read-cookies 进程内解密、按作用域附加；值不经过模型。" },
  { title: "发出请求并处理重定向", detail: "每一跳重新判定作用域，跨域丢弃调用方的 authorization。" },
  { title: "响应脱敏", detail: "登记过的值在正文 / Base64 / 头 / Location 中被替换并计数。" },
  { title: "审计与返回", detail: "写一条链式记录，签名锚点保护；把脱敏后的响应交给 AI。" },
];
