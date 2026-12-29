import { Col, Row } from "antd";
import { FACTS, SECTIONS } from "../content/site";

export function What() {
  return (
    <section className="section" id="what">
      <div className="container">
        <div className="section-head">
          <div className="eyebrow">{SECTIONS.what.eyebrow}</div>
          <h2>{SECTIONS.what.title}</h2>
          <p>{SECTIONS.what.intro}</p>
        </div>

        <Row gutter={[16, 16]}>
          {FACTS.map((f) => (
            <Col xs={24} md={8} key={f.title}>
              <div className="fact">
                <div className="fact-title">{f.title}</div>
                <div className="fact-detail">{f.detail}</div>
              </div>
            </Col>
          ))}
        </Row>
      </div>
    </section>
  );
}
