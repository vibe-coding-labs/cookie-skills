/**
 * All the copy on the site, in one place.
 *
 * Two rules govern this file:
 *
 * 1. Every claim about enforcement maps to a numbered invariant in
 *    read-cookies/docs/security.md — the `source` field names the section so a
 *    reader can check the document (and its tests) instead of taking marketing
 *    copy on faith.
 * 2. Short beats complete. Each section states its point in one or two
 *    sentences; how something is enforced lives behind a per-card toggle
 *    rather than in the first screen. test/content.test.ts holds both rules.
 */

/** Public URL of this site; keep server-url.txt in the repo root in sync. */
export const WEBSITE_URL = "https://vibe-coding-labs.github.io/cookie-skills/";

/** Canonical published URL, shown in the footer so the page states where it lives. */
export const WEBSITE_LABEL = "vibe-coding-labs.github.io/cookie-skills";

/** Where the site itself lives in the repo (GitHub pages deploys from here). */
export const WEBSITE_SOURCE = "https://github.com/vibe-coding-labs/cookie-skills/tree/main/website";

export const HERO = {
  title: "让 AI 用上你的 Cookie",
  titleAccent: "却永远看不到它。",
  /** first-screen body copy: at most two sentences */
  lede: "read-cookies 在本机把一个已登录的会话交给 AI。Cookie 值在工具进程里解密、注入，从不进入模型上下文。",
  /**
   * The first screen has to name the thing that makes this product different:
   * the model's context carries no cookie plaintext. Rendered under the title,
   * before the lede — two sentences.
   */
  claim: "大模型的上下文里没有 Cookie 明文。请求带着 Cookie 出去，值只在工具进程里解密、注入、再脱敏。",
};

export interface SectionCopy {
  eyebrow: string;
  title: string;
  /** section body copy: at most two sentences */
  intro: string;
}

export const SECTIONS = {
  what: {
    eyebrow: "它是什么",
    title: "一个本机进程，隔开 AI 和你的登录态",
    intro: "AI 要的是「已登录的会话」，不是「你的 Cookie」。read-cookies 把两件事拆开：会话留在本机，模型只看到数据。",
  },
  problems: {
    eyebrow: "为什么需要",
    title: "它要修的是「整段凭据外借」",
    intro: "今天的 AI 会调接口、读页面、替你操作后台。为了让它「登录」，我们习惯把凭据交得很彻底。",
  },
  compliance: {
    eyebrow: "如何保证",
    title: "七个不变式，每条都能核对",
    intro: "每条对应 docs/security.md 的一节，并由仓库里的测试证明。",
  },
  start: {
    eyebrow: "开始使用",
    title: "三个入口，同一套策略",
    intro: "选一种接进你的 agent；示例可以直接跑。",
  },
  faq: {
    eyebrow: "常见问题",
    title: "做不到的地方，也写在这里",
    intro: "说清上限，比空承诺有用。",
  },
} satisfies Record<string, SectionCopy>;

export interface CompliancePoint {
  key: string;
  /** AntDesign icon component name (resolved in the component, tree-shakeable) */
  icon: string;
  title: string;
  /** what the tool enforces, stated in one sentence */
  claim: string;
  /** how it is enforced — the mechanism, not the promise (behind a toggle) */
  mechanism: string[];
  /** docs/security.md section this point comes from */
  source: string;
  /** test files that prove it */
  tests: string;
}

export interface ProblemState {
  title: string;
  /** one sentence: the failure a person experiences */
  body: string;
  /** one sentence: why it is unrecoverable */
  symptom: string;
}

export const PROBLEMS: ProblemState[] = [
  {
    title: "把 Cookie 贴进提示词",
    body: "为了让 AI 看后台、调接口，只能把整段 Cookie 复制进对话。",
    symptom: "一次粘贴，等于把登录态交给收不回来的地方。",
  },
  {
    title: "让 AI 读浏览器数据库",
    body: "给它一个能读 Chrome / Firefox 数据库的脚本，它读到的是全部站点的全部会话。",
    symptom: "权限给出后，没法按域名、按时长收回。",
  },
  {
    title: "调试接口把 Cookie 回显",
    body: "echo / debug 接口常把收到的 Cookie 原样返回，代理再转给模型就漏了。",
    symptom: "注入没有错，漏在返回值上。",
  },
  {
    title: "API Key 混在 Cookie 里",
    body: "不少后台把 Bearer token 存进 Cookie 或 localStorage，按「读 Cookie」思路就一起交了。",
    symptom: "想要一个域名的会话，交出了全部凭据。",
  },
];

export const PROBLEMS_PUNCH =
  "凭据一旦离开本机进程，就进入一个你无法审计、无法收回的空间。read-cookies 反过来：值不出去，只让请求出去。";

export const COMPLIANCE: CompliancePoint[] = [
  {
    key: "scope",
    icon: "LineChartOutlined",
    title: "域名作用域：值只去该去的地方",
    claim: "Cookie 只附加到域名、路径、协议都匹配的请求上，重定向每一跳都重新判定。",
    mechanism: [
      "RFC 6265 语义，且更严格：host-only Cookie 不会发往子域名。",
      "secure Cookie 不经过明文 http；路径不匹配就不附加。",
      "每个重定向 hop 重新取 Cookie、重新判定；跨域跳转丢弃调用方的 authorization 头。",
      "这一步在 gatherer 之后执行 —— 即使 gatherer 有 bug，也无法把值送错域名。",
    ],
    source: "docs/security.md §1",
    tests: "test/redact.test.ts、test/platform*.test.ts",
  },
  {
    key: "scrub",
    icon: "FilterOutlined",
    title: "响应脱敏：回来的路上逐字消掉",
    claim: "注入过的每个值都在进程内登记；响应到达 AI 前，正文、Base64、响应头、重定向地址都会被扫描替换。",
    mechanism: [
      "文本正文（JSON / HTML / 纯文本）逐字匹配注入过的值。",
      "Base64 正文按三种字节对齐分别扫描，命中替换为仍可解码的 REDACTED。",
      "所有响应头、重定向链的 Location、最终上报 URL 同样扫描。",
      "命中改写为 [REDACTED:cookie-value] / [REDACTED:credential]，计数写进审计；默认开启。",
      "逐请求可关（scrubSecrets:false / --no-scrub），但这次选择被审计记为 scrub=off。",
      "policy scrubRequired=true 时，上述关闭在 daemon、CLI、MCP 三个入口一律被拒。",
    ],
    source: "docs/security.md §2",
    tests: "test/redact.test.ts、test/platform20.test.ts",
  },
  {
    key: "no-leak-endpoints",
    icon: "ApiOutlined",
    title: "没有一个端点会返回凭据材料",
    claim: "/v1/request、/v1/check、/v1/cookies/count、list、keys 都不返回 Cookie 名字或值。",
    mechanism: [
      "对外接口只给「状态 + 计数 + 脱敏后的响应」，没有路径把存储里的值序列化出去。",
      "keys 只列 localStorage 的键名，不列值。",
      "check 先脱敏响应体再给三态判定 —— 登录端点回显的新 token 不会漏。",
    ],
    source: "docs/security.md §3",
    tests: "test/platform15.test.ts、test/platform19.test.ts",
  },
  {
    key: "export-gate",
    icon: "LockOutlined",
    title: "明文导出要人确认",
    claim: "cookies 默认打码为 redacted(len=N)；--reveal 必须由人在终端输入 yes，非交互会话直接拒绝。",
    mechanism: [
      "TTY 里输入 yes/y 才打印明文；管道、CI、agent shell 一律 exit 2。",
      "同一道闸门也管 keys --reveal 与未加密的 export。",
      "确认过的 --reveal 写 cookie-export 审计事件（不含值），并在 stderr 打明文告警。",
    ],
    source: "docs/security.md §4、§4b",
    tests: "test/platform17.test.ts、test/platform18.test.ts",
  },
  {
    key: "entry-points",
    icon: "BranchesOutlined",
    title: "三个入口，同一套策略",
    claim: "daemon、CLI、MCP 走同一个 evaluate() 与同一份审计，AI 换不了更松的入口。",
    mechanism: [
      "daemon：bearer token（admin 或 scoped），adminCanProxy 决定 token 的 maxCookies / cookieNames，每跳重新判定。",
      "CLI send / check：经 gateLocalRequest 走同一 evaluate()，匿名本地调用记为 local-cli。",
      "MCP stdio 没有 bearer token，因此按 admin 身份受 lockdown（adminCanProxy=false）约束，只留只读统计工具。",
      "scoped token 可只给某个域名、某条路径、若干 Cookie 名、时限与次数上限。",
    ],
    source: "docs/security.md §4b",
    tests: "test/platform8.test.ts、test/platform19.test.ts、test/platform20.test.ts",
  },
  {
    key: "audit",
    icon: "SafetyCertificateOutlined",
    title: "全量审计，且能证明没被改",
    claim: "每次读取、注入、拒绝、导出都落一条 JSONL，记录间 sha256 链式相连，链头再由 HMAC 锚点签名。",
    mechanism: [
      "记录只有指纹、域名、路径、计数、脱敏次数、请求 id；查询串写入时被剥离。",
      "每条带 prev + hash = sha256(prev + 规范化记录)，audit verify 能定位被改、被插入、被挖洞的那一行。",
      "整段截断重建由签名锚点识别：锚点签链头、链尾与计数，key 存于工作区（0600，只打印指纹）。",
      "audit anchor export 产出可离线比对的见证文件（只有链头/链尾/计数）；compare / import 判定一致与否。",
      "storage verify 把链、锚点、导入的见证一起核对。",
    ],
    source: "docs/security.md §5",
    tests: "test/platform2.test.ts、test/platform13.test.ts、test/platform21.test.ts",
  },
  {
    key: "isolation",
    icon: "CloudServerOutlined",
    title: "只在本机回环上运行",
    claim: "daemon 只绑 127.0.0.1，这是硬不变式：任何非回环 host 在启动时就被拒绝。",
    mechanism: [
      "0.0.0.0、局域网 IP、:: 等地址在启动校验时直接报错退出。",
      "listen 之后再次核对实际绑定地址。",
      "没有任何配置路径能把 Cookie 注入暴露到本机之外。",
    ],
    source: "docs/security.md §6",
    tests: "test/server.test.ts",
  },
];

export interface FaqItem {
  q: string;
  /** at most two sentences */
  a: string;
}

/** Five questions that carry the whole argument; the honest limits sit beside them. */
export const FAQ: FaqItem[] = [
  {
    q: "AI 真的接触不到 Cookie 值吗？",
    a: "正常路径上接触不到：值在工具进程内解密、注入，响应里的值在返回前已被替换。唯一例外是你在终端亲手确认过的 --reveal。",
  },
  {
    q: "那 AI 怎么「使用」登录态？",
    a: "通过本机 daemon、CLI 或 MCP 发起请求，拿到的是接口返回的数据，不是凭据本身。",
  },
  {
    q: "这和把 Cookie 直接喂给模型有什么区别？",
    a: "提示词里的值会进历史、日志和后续上下文，且收不回来。read-cookies 的注入在进程边界内完成，scoped token 还能限定域名、路径、次数与有效期。",
  },
  {
    q: "AI 被提示词注入，让它去 echo 接口回显呢？",
    a: "响应脱敏默认开启：注入过的值出现在正文、响应头、重定向地址或 Base64 里都会被替换并计数。组织强制 scrubRequired 时，三个入口一致拒绝关闭脱敏。",
  },
  {
    q: "审计日志能证明没被改吗？",
    a: "局部修改、插入、中间删除会被 sha256 链在 audit verify 里指出行号；整段重建由 HMAC 锚点识别。",
  },
];

/** What the tool explicitly does not do. A list, not prose. */
export const LIMITS: string[] = [
  "同权限的其他进程（含 AI 自己的 shell）能直接读浏览器数据库、keychain 或本工具文件 —— 这需要沙箱等互补手段。",
  "目标站点始终能看到自己的 Cookie，这正是「复用会话」的含义。",
  "值被站点变换过（哈希、截断、拆分）时逐字匹配失效；短于 8 字节的值在自由文本中不替换。",
  "审计链是「防篡改可察觉」，不是「不可篡改」—— 拿到 key 的人可以重新签名。",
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

/** Getting-started snippets, one per entry point. */
export const QUICKSTART: Array<{ name: string; snippet: string }> = [
  {
    name: "Daemon",
    snippet: `# 任何语言都可以：本机 daemon，127.0.0.1
curl -s http://127.0.0.1:8787/v1/request \\
  -H "authorization: Bearer $READ_COOKIES_TOKEN" \\
  -H "content-type: application/json" \\
  -d '{"url":"https://api.example.com/v1/me","method":"GET"}'

# 返回脱敏后的响应；Cookie 从未出现在这个响应里`,
  },
  {
    name: "CLI",
    snippet: `# 一次注入，打印脱敏后的响应
node src/cli.ts send --url https://api.example.com/v1/me

# 策略与审计和 daemon 完全相同（gateLocalRequest）
node src/cli.ts policy scrub-required on`,
  },
  {
    name: "MCP",
    snippet: `# MCP stdio：工具调用走同一份策略
cookies_proxy_request { "url": "https://api.example.com/v1/me" }
cookies_check        { "url": "https://api.example.com/login" }
cookies_count        { "domain": "example.com" }

# lockdown 时 adminCanProxy=false 会拦住写入类工具`,
  },
];

/** The three points that make the "no plaintext in the model" claim checkable.
 * Every entry names a docs/security.md section and the test files that prove
 * it — same rule as COMPLIANCE, so the hero's claim is not marketing copy. */
export interface FeatureFact {
  title: string;
  detail: string;
  /** docs/security.md section this fact comes from */
  source: string;
  /** test files that prove it */
  tests: string;
}

export const FEATURE_FACTS: FeatureFact[] = [
  {
    title: "响应里回显的 Cookie 会被消掉",
    detail: "注入过的每个值都在进程内登记；回到 AI 前，正文、Base64、响应头、重定向地址逐字扫描替换。",
    source: "docs/security.md §2",
    tests: "test/redact.test.ts",
  },
  {
    title: "没有任何端点返回凭据",
    detail: "/v1/request、/v1/check、/v1/cookies/count 与 keys 接口只给状态、计数和脱敏响应。",
    source: "docs/security.md §3",
    tests: "test/platform15.test.ts",
  },
  {
    title: "明文导出必须由人确认",
    detail: "cookies 默认打码；--reveal 只在真实终端输入 yes 才打印，管道与 agent shell 直接拒绝。",
    source: "docs/security.md §4",
    tests: "test/platform17.test.ts、test/platform18.test.ts",
  },
];

/** A compact set of facts under the hero: what it is, in three lines. */
export const FACTS: Array<{ title: string; detail: string }> = [
  {
    title: "本机进程，不是云服务",
    detail: "CLI、127.0.0.1 上的 daemon、MCP stdio 三种方式，没有账号、没有上传。",
  },
  {
    title: "给 AI 用的注入层",
    detail: "模型给出 URL，工具取 Cookie、按作用域附加、脱敏响应。",
  },
  {
    title: "零运行时依赖",
    detail: "有 Node ≥ 22.18 就能跑；100 种语言的 SDK 都是同一个 daemon 的客户端。",
  },
];
