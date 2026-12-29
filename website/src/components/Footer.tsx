import { GithubOutlined } from "@ant-design/icons";
import { WEBSITE_LABEL, WEBSITE_SOURCE, WEBSITE_URL } from "../content/site";

export function Footer() {
  return (
    <footer className="foot">
      <div className="container">
        <div>
          <span style={{ color: "var(--text)", fontWeight: 600 }}>read-cookies</span>{" "}
          <span>· 让 AI 用上你的 Cookie，却永远看不到它 · Apache-2.0 License</span>
        </div>
        <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "center" }}>
          <a href={WEBSITE_SOURCE} target="_blank" rel="noopener noreferrer">
            官网源码
          </a>
          <a
            href="https://github.com/vibe-coding-labs/cookie-skills"
            target="_blank"
            rel="noopener noreferrer"
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <GithubOutlined /> GitHub
          </a>
          <span>Node ≥ 22.18 · 零运行时依赖</span>
          <a href={WEBSITE_URL} target="_blank" rel="noopener noreferrer" title="本站发布地址">
            {WEBSITE_LABEL}
          </a>
        </div>
      </div>
    </footer>
  );
}
