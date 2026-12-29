import { CodeOutlined, GithubOutlined } from "@ant-design/icons";
import { Button, Space, Tag } from "antd";
import { RepoBadge } from "./RepoBadge";
import { REPO_URL } from "../lib/githubStars";
import { VARS } from "../theme";

export function Hero() {
  return (
    <header style={{ paddingTop: 72, paddingBottom: 64, position: "relative", overflow: "hidden" }}>
      {/* a faint grid, drawn locally — no images, no external assets */}
      <div
        aria-hidden
        style={{
          position: "absolute",
          inset: 0,
          backgroundImage: `linear-gradient(var(--grid) 1px, transparent 1px), linear-gradient(90deg, var(--grid) 1px, transparent 1px)`,
          backgroundSize: "48px 48px",
          maskImage: "radial-gradient(ellipse 70% 60% at 50% 0%, #000 30%, transparent 100%)",
          WebkitMaskImage: "radial-gradient(ellipse 70% 60% at 50% 0%, #000 30%, transparent 100%)",
          pointerEvents: "none",
        }}
      />
      <div className="container" style={{ position: "relative" }}>
        <RepoBadge />

        <Space size={8} style={{ marginBottom: 20 }}>
          <Tag style={{ margin: 0, background: "transparent", borderColor: VARS.accent, color: VARS.accent }}>
            开源 · Apache-2.0
          </Tag>
          <Tag style={{ margin: 0, background: "transparent", borderColor: VARS.border, color: VARS.textMuted }}>
            Node ≥ 22.18 · 零运行时依赖
          </Tag>
          <Tag style={{ margin: 0, background: "transparent", borderColor: VARS.border, color: VARS.textMuted }}>
            macOS
          </Tag>
        </Space>

        <h1
          style={{
            fontSize: "clamp(34px, 5.2vw, 62px)",
            lineHeight: 1.08,
            fontWeight: 700,
            letterSpacing: "-0.035em",
            margin: "0 0 20px",
            maxWidth: 900,
          }}
        >
          让 AI 用上你的 Cookie，
          <br />
          <span style={{ color: VARS.accent }}>却永远看不到它。</span>
        </h1>

        <p style={{ color: VARS.textMuted, fontSize: 18, maxWidth: 680, margin: "0 0 28px" }}>
          read-cookies 是一个只在你本机运行的 Cookie 注入工具。AI 代理可以带着你已登录的会话去调接口、看后台；
          Cookie 值在工具进程里完成解密与注入，从不进入模型的上下文。
        </p>

        <Space size={12} wrap>
          <Button type="primary" size="large" href="#compliance" icon={<CodeOutlined />}>
            看合规是怎么做到的
          </Button>
          <Button size="large" href={REPO_URL} target="_blank" rel="noopener noreferrer" icon={<GithubOutlined />}>
            查看源码
          </Button>
        </Space>

        <div className="split" style={{ marginTop: 56 }}>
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
