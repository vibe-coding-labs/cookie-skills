import { Card, Col, Row } from "antd";
import { PROBLEMS } from "../content/site";
import { VARS } from "../theme";

export function Problems() {
  return (
    <section className="section" id="problems">
      <div className="container">
        <div className="section-head">
          <div className="eyebrow">It solves these problems</div>
          <h2>它解决的，是 AI 时代「登录态外借」的老毛病</h2>
          <p>
            今天的 AI 已经会调接口、读页面、替你操作后台。问题是：为了让它「登录」，我们习惯把凭据交出去，
            而且交得很彻底。下面四种做法你可能都用过。
          </p>
        </div>
        <Row gutter={[18, 18]}>
          {PROBLEMS.map((p) => (
            <Col xs={24} md={12} key={p.title}>
              <div className="problem">
                <h3>{p.title}</h3>
                <p>{p.body}</p>
                <div className="symptom">
                  <span aria-hidden style={{ color: VARS.warn, flex: "none" }}>
                    ▲
                  </span>
                  <span>{p.symptom}</span>
                </div>
              </div>
            </Col>
          ))}
        </Row>

        <Card
          style={{ marginTop: 26, background: VARS.surfaceAlt, borderColor: VARS.border }}
          styles={{ body: { padding: "20px 24px" } }}
        >
          <p style={{ margin: 0, fontSize: 15 }}>
            <strong style={{ color: VARS.accent }}>共同点：</strong>凭据一旦离开本机进程，就进入了一个你无法审计、
            无法收回、也无法证明「它没被用过」的空间。read-cookies 的做法反过来：
            <strong>值不出去，只让请求出去。</strong>
          </p>
        </Card>
      </div>
    </section>
  );
}
