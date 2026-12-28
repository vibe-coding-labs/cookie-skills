import { Col, Row } from "antd";
import { VARS } from "../theme";

const FACTS = [
  {
    t: "一个本机进程，不是云服务",
    d: "read-cookies 以 CLI / 本机 daemon（127.0.0.1）/ MCP stdio 三种方式运行在你自己的机器上。没有账号、没有上传、没有远端服务。",
  },
  {
    t: "它是给 AI 用的注入层",
    d: "AI 说不清也不该知道 Cookie 值。它只给出要访问的 URL，工具负责取 Cookie、按域名作用域附加、发请求，再把脱敏后的响应交回去。",
  },
  {
    t: "零运行时依赖",
    d: "Node ≥ 22.18，直接用内置模块运行（node src/cli.ts），不需要 npm install 任何库。100 种语言的 SDK 只是薄客户端，说的都是同一个 daemon 协议。",
  },
];

export function What() {
  return (
    <section className="section" id="what">
      <div className="container">
        <div className="section-head">
          <div className="eyebrow">What it is</div>
          <h2>一句话：它是 AI 与你浏览器登录态之间的那道闸门</h2>
          <p>
            AI 需要的是「已登录的会话」，不是「你的 Cookie」。read-cookies
            把这两件事拆开：会话留在本机进程里，模型只看到接口返回的数据。
          </p>
        </div>

        <Row gutter={[18, 18]}>
          {FACTS.map((f) => (
            <Col xs={24} md={8} key={f.t}>
              <div
                style={{
                  border: `1px solid ${VARS.border}`,
                  borderRadius: 12,
                  background: VARS.surface,
                  padding: "20px 22px",
                  height: "100%",
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 15.5, marginBottom: 8 }}>{f.t}</div>
                <div style={{ color: VARS.textMuted, fontSize: 13.5 }}>{f.d}</div>
              </div>
            </Col>
          ))}
        </Row>

        <div className="pane" style={{ marginTop: 22 }}>
          <div className="pane-head">
            <span className="dot" style={{ background: VARS.accent }} />
            开始使用
          </div>
          <div className="pane-body">
            <pre>
              <span className="c"># 零依赖：有 Node ≥ 22.18 就能跑</span>
              {"\n"}
              <span className="k">git</span> clone https://github.com/vibe-coding-labs/cookie-skills
              {"\n"}
              <span className="k">cd</span> cookie-skills/read-cookies
              {"\n\n"}
              <span className="c"># 看有哪些浏览器 / 多少个 Cookie（不打印值）</span>
              {"\n"}
              <span className="k">node</span> src/cli.ts list
              {"\n\n"}
              <span className="c"># 用已登录的会话发一次请求（Cookie 不出本机）</span>
              {"\n"}
              <span className="k">node</span> src/cli.ts send --url https://api.example.com/v1/me
            </pre>
          </div>
        </div>
      </div>
    </section>
  );
}
