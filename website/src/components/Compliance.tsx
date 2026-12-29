import { Col, Row } from "antd";
import { useState } from "react";
import { COMPLIANCE, SECTIONS } from "../content/site";
import { iconFor } from "./icons";
import { VARS } from "../theme";

/**
 * Seven invariants. The first screen carries only the claim and where to
 * check it; the mechanism (how it is done, bullet by bullet) opens per card on
 * request. This is the whole reason the page got shorter.
 */
export function Compliance() {
  return (
    <section className="section" id="compliance">
      <div className="container">
        <div className="section-head">
          <div className="eyebrow">{SECTIONS.compliance.eyebrow}</div>
          <h2>{SECTIONS.compliance.title}</h2>
          <p>{SECTIONS.compliance.intro}</p>
        </div>

        <Row gutter={[16, 16]}>
          {COMPLIANCE.map((pt) => (
            <Col xs={24} lg={12} key={pt.key}>
              <Point point={pt} />
            </Col>
          ))}
        </Row>
      </div>
    </section>
  );
}

function Point({ point }: { point: (typeof COMPLIANCE)[number] }) {
  const [open, setOpen] = useState(false);
  const panelId = `point-${point.key}`;

  return (
    <div className="point">
      <div className="point-head">
        <span style={{ color: VARS.accent, fontSize: 18, lineHeight: 1 }}>{iconFor(point.icon)}</span>
        <h3>{point.title}</h3>
      </div>
      <p className="claim">{point.claim}</p>
      <div className="point-foot">
        <span>{point.source}</span>
        <span>{point.tests}</span>
      </div>
      <button
        type="button"
        className="point-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "收起实现细节" : "看实现细节"}
      </button>
      {open && (
        <ul id={panelId} className="point-mechanism">
          {point.mechanism.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
