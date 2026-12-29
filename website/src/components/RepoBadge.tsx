import { StarFilled as StarIcon, GithubOutlined as GithubIcon } from "@ant-design/icons";
import { useEffect, useRef, useState } from "react";
import {
  REPO_NAME,
  REPO_URL,
  fetchRepoStars,
  loadStars,
  safeLocalStorage,
  type StarsResult,
} from "../lib/githubStars";

const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

/**
 * GitHub repo badge: the repo name, the star count, and a link.
 *
 * The link renders on first paint — it is the primary use, going to the repo;
 * the count fills in from `loadStars`, which serves a cached number for an
 * hour and keeps the last known one when GitHub is unreachable. The count slot
 * keeps a fixed min-width so a late number never shifts the layout.
 */
export function RepoBadge({ align = "start", compact = false }: { align?: "start" | "end"; compact?: boolean }) {
  const [result, setResult] = useState<StarsResult | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void (async () => {
      // loadStars never rejects; the catch is only a guard for a future change
      const r = await loadStars({
        storage: safeLocalStorage(),
        now: () => Date.now(),
        fetchStars: () => fetchRepoStars(),
      }).catch((): StarsResult => ({ stars: null, source: "none" }));
      if (alive.current) setResult(r);
    })();
    return () => {
      alive.current = false;
    };
  }, []);

  const stars = result?.stars ?? null;
  const countText = stars === null ? null : NUMBER_FORMAT.format(stars);

  return (
    <a
      className={compact ? "repo-badge compact" : "repo-badge"}
      href={REPO_URL}
      target="_blank"
      rel="noopener noreferrer"
      style={{ alignSelf: align === "end" ? "flex-end" : "flex-start" }}
      title={countText === null ? REPO_NAME : `, ${stars} 个 star`}
    >
      <GithubIcon aria-hidden />
      <span className="repo-badge-name">{REPO_NAME}</span>
      <span
        className="repo-badge-stars"
        aria-label={countText === null ? "star 数加载中" : `${stars} 个 star`}
      >
        <StarIcon aria-hidden />
        <span className={countText === null ? "repo-badge-count pending" : "repo-badge-count"}>
          {countText ?? "—"}
        </span>
      </span>
    </a>
  );
}
