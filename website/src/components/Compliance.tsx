import { Col, Row, Tag, Timeline } from "antd";
import { COMPLIANCE, FLOW } from "../content/site";
import { iconFor } from "./icons";
import { VARS } from "../theme";

export function Compliance() {
  return (
    <section className="section" id="compliance">
      <div className="container">
        <div className="section-head">
          <div className="eyebrow">How it is enforced</div>
          <h2>不是一个承诺，是七条可核对的不变式</h2>
          <p>
            下面每一条都对应 <span className="inline-code">docs/security.md</span> 里的一节，并标注了证明它的测试。
            想看代码就看代码，想看测试就跑测试 —— 不需要相信这页。
          </p>
        </div>

        <Row gutter={[18, 18]}>
          {COMPLIANCE.map((pt) => (
            <Col xs={24} lg={12} key={pt.key}>
              <div className="point" style={{ height: "100%" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                  <span style={{ color: VARS.accent, fontSize: 20 }}>{iconFor(pt.icon)}</span>
                  <h3 style={{ margin: 0 }}>{pt.title}</h3>
                </div>
                <p className="claim">{pt.claim}</p>
                <ul>
                  {pt.mechanism.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
                <div className="point-foot">
                  <span>{pt.source}</span>
                  <span style={{ opacity: 0.8 }}>{pt.tests}</span>
                </div>
              </div>
            </Col>
          ))}
        </Row>
      </div>

      <div className="container" style={{ marginTop: 72 }}>
        <div className="section-head">
          <div className="eyebrow">One request, end to end</div>
          <h2>一次请求里，凭据经过哪几道关</h2>
          <p>从左到右是完整的路径。注意：模型只出现在第一步和最后一步，值从不途经它。</p>
        </div>
        <Row gutter={[28, 28]}>
          <Col xs={24} lg={14}>
            <Timeline
              items={FLOW.map((f, i) => ({
                color: i === 2 ? VARS.warn : VARS.accent,
                children: (
                  <div style={{ paddingBottom: 8 }}>
                    <div style={{ fontWeight: 600, fontSize: 15 }}>
                      {String(i + 1).padStart(2, "0")} · {f.title}
                    </div>
                    <div style={{ color: VARS.textMuted, fontSize: 13.5 }}>{f.detail}</div>
                  </div>
                ),
              }))}
            />
          </Col>
          <Col xs={24} lg={10}>
            <div className="pane" style={{ height: "100%" }}>
              <div className="pane-head">
                <span className="dot" style={{ background: VARS.accent }} />
                自己验证一遍
              </div>
              <div className="pane-body">
                <pre>
                  <span className="c"># 1. 跑全量测试（含脱敏与审计链）</span>
                  {"\n"}
                  <span className="k">cd</span> read-cookies && <span className="k">npm</span> test
                  {"\n\n"}
                  <span className="c"># 2. 看审计链是否自洽</span>
                  {"\n"}
                  <span className="k">node</span> src/cli.ts audit verify
                  {"\n\n"}
                  <span className="c"># 3. 签一个锚点并导出见证</span>
                  {"\n"}
                  <span className="k">node</span> src/cli.ts audit anchor sign
                  {"\n"}
                  <span className="k">node</span> src/cli.ts audit anchor export ./witness.json
                  {"\n\n"}
                  <span className="c"># 4. 读安全模型原文</span>
                  {"\n"}
                  docs/security.md
                </pre>
              </div>
            </div>
            <div style={{ marginTop: 14 }}>
              <TagRow />
            </div>
          </Col>
        </Row>
      </div>
    </section>
  );
}

/** Small horizontal tag row under the "verify it yourself" pane. */
function TagRow() {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      <Tag style={{ background: "transparent", borderColor: VARS.border, color: VARS.textMuted, margin: 0 }}>
        audit verify
      </Tag>
      <Tag style={{ background: "transparent", borderColor: VARS.border, color: VARS.textMuted, margin: 0 }}>
        audit anchor
      </Tag>
      <Tag style={{ background: "transparent", borderColor: VARS.border, color: VARS.textMuted, margin: 0 }}>
        policy scrub-required
      </Tag>
      <Tag style={{ background: "transparent", borderColor: VARS.border, color: VARS.textMuted, margin: 0 }}>
        127.0.0.1 only
      </Tag>
    </div>
  );
}
