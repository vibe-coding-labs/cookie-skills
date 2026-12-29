import { Segmented } from "antd";
import { useState } from "react";
import { FLOW, QUICKSTART, SECTIONS } from "../content/site";
import { VARS } from "../theme";

const NAMES = QUICKSTART.map((q) => q.name);
type Surface = (typeof NAMES)[number];

/**
 * Where to start: the three entry points that all share one policy, plus the
 * six-step path a request actually takes. Both are skim material — the code
 * snippet answers "how do I call it", the steps answer "what happens inside".
 */
export function Start() {
  const [surface, setSurface] = useState<Surface>(NAMES[0]);
  const snippet = QUICKSTART.find((q) => q.name === surface)?.snippet ?? "";

  return (
    <section className="section" id="start">
      <div className="container">
        <div className="section-head">
          <div className="eyebrow">{SECTIONS.start.eyebrow}</div>
          <h2>{SECTIONS.start.title}</h2>
          <p>{SECTIONS.start.intro}</p>
        </div>

        <div className="start-grid">
          <div className="start-code">
            <div className="pane-head">
              <Segmented<Surface>
                size="small"
                options={NAMES as unknown as Surface[]}
                value={surface}
                onChange={(v) => setSurface(v)}
              />
            </div>
            <div className="pane-body">
              <pre>{snippet}</pre>
            </div>
          </div>

          <ol className="flow">
            {FLOW.map((f, i) => (
              <li key={f.title} style={i === 2 ? { borderColor: VARS.warn } : undefined}>
                <span className="flow-n">{String(i + 1).padStart(2, "0")}</span>
                <span className="flow-t">{f.title}</span>
                <span className="flow-d">{f.detail}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
