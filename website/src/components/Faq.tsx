import { Collapse } from "antd";
import { FAQ, LIMITS, SECTIONS } from "../content/site";
import { VARS } from "../theme";

export function Faq() {
  return (
    <section className="section" id="faq">
      <div className="container">
        <div className="section-head">
          <div className="eyebrow">{SECTIONS.faq.eyebrow}</div>
          <h2>{SECTIONS.faq.title}</h2>
          <p>{SECTIONS.faq.intro}</p>
        </div>

        <Collapse
          accordion
          bordered
          style={{ background: VARS.surface, borderColor: VARS.border }}
          items={FAQ.map((f) => ({
            key: f.q,
            label: <span className="faq-q">{f.q}</span>,
            children: (
              <div className="faq-a-wrap">
                <p className="faq-a">{f.a}</p>
              </div>
            ),
          }))}
        />

        <div className="limits">
          <div className="limits-title">
            <span style={{ color: VARS.warn }}>诚实的上限</span>
          </div>
          <ul>
            {LIMITS.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          <div className="limits-src">出处：read-cookies/docs/security.md，Out of scope 一节</div>
        </div>
      </div>
    </section>
  );
}
