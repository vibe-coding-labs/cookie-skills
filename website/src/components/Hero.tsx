import { CodeOutlined, GithubOutlined } from "@ant-design/icons";
import { Button, Space, Tag } from "antd";
import { REPO_URL } from "../lib/githubStars";
import { FEATURE_FACTS, HERO } from "../content/site";
import { VARS } from "../theme";

const TAG_STYLE = { margin: 0, background: "transparent", borderColor: VARS.border, color: VARS.textMuted };

export function Hero() {
  return (
    <header className="hero" id="top">
      {/* a faint grid, drawn locally — no images, no external assets */}
      <div aria-hidden className="hero-grid" />
      <div className="container" style={{ position: "relative" }}>
        <Space size={8} wrap style={{ marginBottom: 24 }}>
          <Tag style={TAG_STYLE}>CLI / daemon / MCP</Tag>
          <Tag style={TAG_STYLE}>Apache-2.0</Tag>
          <Tag style={TAG_STYLE}>macOS / Node ≥ 22.18</Tag>
        </Space>

        <h1 className="hero-title">
          {HERO.title}
          <br />
          <span style={{ color: VARS.accent }}>{HERO.titleAccent}</span>
        </h1>

        <p className="hero-claim">{HERO.claim}</p>
        <p className="hero-lede">{HERO.lede}</p>

        {/* three checkable facts, right under the claim: each names the
            docs/security.md section and the test files that prove it */}
        <ul className="hero-facts">
          {FEATURE_FACTS.map((f) => (
            <li key={f.title} className="hero-fact">
              <span className="hero-fact-title">{f.title}</span>
              <span className="hero-fact-detail">{f.detail}</span>
              <span className="hero-fact-source">
                {f.source} · {f.tests}
              </span>
            </li>
          ))}
        </ul>

        <Space size={12} wrap>
          <Button type="primary" size="large" href="#compliance" icon={<CodeOutlined />}>
            看合规是怎么做到的
          </Button>
          <Button size="large" href={REPO_URL} target="_blank" rel="noopener noreferrer" icon={<GithubOutlined />}>
            查看源码
          </Button>
        </Space>

        <div className="split">
          <div className="pane">
            <div className="pane-head">
              <span className="dot" style={{ background: VARS.danger }} />
              AI 看到的（上下文里的样子）
            </div>
            <div className="pane-body">
              <pre>
                <span className="c"># 调用本机 daemon，值在工具进程内完成注入</span>
                {"\n"}
                <span className="k">POST</span> /v1/request {"{"}
                {"\n"}
                {"  "}<span className="s">"url"</span>: "https://api.example.com/v1/me",
                {"\n"}
                {"  "}<span className="s">"method"</span>: "GET"
                {"\n"}
                {"}"}
                {"\n\n"}
                <span className="c"># 返回给模型的响应（脱敏后）</span>
                {"\n"}
                {"{"} "user": "alice", "cookie": <span className="redacted">"[REDACTED:cookie-value]"</span> {"}"}
              </pre>
            </div>
          </div>

          <div className="pane">
            <div className="pane-head">
              <span className="dot" style={{ background: VARS.warn }} />
              工具内部发生的（不离开本机）
            </div>
            <div className="pane-body">
              <pre>
                <span className="c"># 仅在这台机器、这个进程里</span>
                {"\n"}
                <span className="k">decrypt</span> chrome/Default → sid=<span className="secret">••••••••</span>
                {"\n"}
                <span className="k">attach</span>  Cookie 仅因域名后缀匹配 → api.example.com
                {"\n"}
                <span className="k">send</span>    → 上游
                {"\n"}
                <span className="k">scrub</span>   → Cookie: sid=<span className="redacted">[REDACTED:cookie-value]</span>
                {"\n"}
                <span className="k">audit</span>   → 链式记录 + 签名锚点
                {"\n\n"}
                <span className="safe">✓ 值从未离开本机进程</span>
              </pre>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
