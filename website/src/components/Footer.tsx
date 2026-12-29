import { GithubOutlined } from "@ant-design/icons";
import { WEBSITE_LABEL, WEBSITE_SOURCE, WEBSITE_URL } from "../content/site";
import { REPO_URL } from "../lib/githubStars";

export function Footer() {
  return (
    <footer className="foot">
      <div className="container">
        <div className="foot-tagline">
          <span style={{ color: "var(--text)", fontWeight: 600 }}>read-cookies</span>
          <span>值不出去，只让请求出去</span>
          <span>Apache-2.0</span>
        </div>
        <div className="foot-links">
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
            <GithubOutlined /> GitHub
          </a>
          <a href={WEBSITE_SOURCE} target="_blank" rel="noopener noreferrer">
            官网源码
          </a>
          <a href={WEBSITE_URL} target="_blank" rel="noopener noreferrer" title="本站发布地址">
            {WEBSITE_LABEL}
          </a>
        </div>
      </div>
    </footer>
  );
}
