import { useState } from "react";
import { Collapse, Segmented, Tag } from "antd";
import { FAQ } from "../content/site";
import { VARS } from "../theme";

const SURFACES = ["Daemon", "CLI", "MCP"] as const;
type Surface = (typeof SURFACES)[number];

const SNIPPETS: Record<Surface, string> = {
  Daemon: `# 任何语言都可以：本机 daemon，127.0.0.1
curl -s http://127.0.0.1:8787/v1/request \\
  -H "authorization: Bearer $READ_COOKIES_TOKEN" \\
  -H "content-type: application/json" \\
  -d '{"url":"https://api.example.com/v1/me","method":"GET"}'

# 返回的是脱敏后的响应；Cookie 从未出现在这个响应里`,
  CLI: `# 一次注入，打印脱敏后的响应
node src/cli.ts send --url https://api.example.com/v1/me

# 策略与审计和 daemon 完全相同（gateLocalRequest）
# 组织级强制脱敏：
node src/cli.ts policy scrub-required on`,
  MCP: `# MCP stdio：工具调用同样走同一份策略
cookies_proxy_request { "url": "https://api.example.com/v1/me" }
cookies_check        { "url": "https://api.example.com/login" }
cookies_count        { "domain": "example.com" }

# lockdown 时 adminCanProxy=false 会拦住写入类工具`,
};

export function Faq() {
  const [surface, setSurface] = useState<Surface>("Daemon");

  return (
    <section className="section" id="faq">
      <div className="container">
        <div className="section-head">
          <div className="eyebrow">FAQ</div>
          <h2>常见问题，以及我们承认的边界</h2>
          <p>不回避「做不到」的部分 —— 一个合规产品最值钱的东西是它明确说出的上限。</p>
        </div>

        <div
          style={{
            border: `1px solid ${VARS.border}`,
            borderRadius: 14,
            background: VARS.surface,
            overflow: "hidden",
            marginBottom: 26,
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
              padding: "14px 20px",
              borderBottom: `1px solid ${VARS.border}`,
            }}
          >
            <span style={{ fontSize: 14, color: VARS.textMuted }}>接到你自己的 agent：三个入口，同一套策略</span>
            <Segmented<Surface>
              options={SURFACES as unknown as Surface[]}
              value={surface}
              onChange={(v) => setSurface(v)}
            />
          </div>
          <div className="pane-body">
            <pre>{SNIPPETS[surface]}</pre>
          </div>
        </div>

        <Collapse
          accordion
          bordered
          size="large"
          style={{ background: VARS.surface, borderColor: VARS.border }}
          items={FAQ.map((f) => ({
            key: f.q,
            label: <span style={{ fontSize: 15, fontWeight: 500 }}>{f.q}</span>,
            children: <p style={{ color: VARS.textMuted, margin: "0 0 4px", fontSize: 14 }}>{f.a}</p>,
          }))}
        />

        <div
          style={{
            marginTop: 26,
            border: `1px solid ${VARS.border}`,
            borderLeft: `3px solid ${VARS.warn}`,
            borderRadius: 12,
            padding: "18px 22px",
            background: VARS.surfaceAlt,
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 6 }}>
            <span style={{ color: VARS.warn }}>诚实的上限</span>
          </div>
          <div style={{ color: VARS.textMuted, fontSize: 14 }}>
            同一个用户权限下的其他进程（含 AI 自己的 shell）可以直接读浏览器数据库、keychain 或本工具的文件 ——
            这不是本工具能拦住的，需要沙箱等互补手段。目标站点始终能看到自己的 Cookie（这正是「复用会话」的含义）。
            值被站点变换过（哈希、截断、拆分）时逐字匹配会失效；短于 8 字节的值在自由文本中不做替换。
            审计链是「防篡改可察觉」，不是「不可篡改」—— 签名锚点让整段重建暴露，但拿到 key 的人可以重新签名。
          </div>
          <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Tag style={{ background: "transparent", borderColor: VARS.border, color: VARS.textMuted, margin: 0 }}>
              docs/security.md · Out of scope
            </Tag>
          </div>
        </div>
      </div>
    </section>
  );
}
