import { Col, Row } from "antd";
import { PROBLEMS, PROBLEMS_PUNCH, SECTIONS } from "../content/site";
import { VARS } from "../theme";

export function Problems() {
  return (
    <section className="section" id="problems">
      <div className="container">
        <div className="section-head">
          <div className="eyebrow">{SECTIONS.problems.eyebrow}</div>
          <h2>{SECTIONS.problems.title}</h2>
          <p>{SECTIONS.problems.intro}</p>
        </div>

        <Row gutter={[16, 16]}>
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

        <p className="punch">
          <strong style={{ color: VARS.accent }}>共同点：</strong>
          {PROBLEMS_PUNCH}
        </p>
      </div>
    </section>
  );
}
