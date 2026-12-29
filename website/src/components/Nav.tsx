import { MenuOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { useEffect, useState } from "react";
import { RepoBadge } from "./RepoBadge";

/**
 * The site's own navigation bar: brand on the left, one link per section, the
 * GitHub badge pinned to the right edge of the viewport (a corner, not a
 * floating card inside the 1120px column).
 *
 * It is `position: sticky` rather than `fixed` so it occupies layout space —
 * the hero does not need a manual top offset, and nothing can slide under it
 * by accident. Every section carries `scroll-margin-top` equal to this bar's
 * height + 16px, so an anchor jump lands with the heading fully visible.
 *
 * Below 768px the links collapse behind one button; the badge stays, because
 * it is the shortest path to the repo. The panel is a plain list inside the
 * bar, not an overlay, so it cannot cover the hero copy.
 */
export const NAV_LINKS: Array<{ href: string; label: string }> = [
  { href: "#what", label: "它是什么" },
  { href: "#problems", label: "为什么需要" },
  { href: "#compliance", label: "合规怎么做到" },
  { href: "#start", label: "开始使用" },
  { href: "#faq", label: "常见问题" },
];

export function Nav() {
  const [open, setOpen] = useState(false);

  // A menu opened on a phone should not survive a resize into desktop, and a
  // click on a link should close it before the jump animation settles.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <nav className="nav" aria-label="站点导航">
      <div className="nav-inner">
        <a className="nav-brand" href="#top">
          <span className="nav-mark" aria-hidden />
          read-cookies
        </a>

        <ul id="nav-links" className={open ? "nav-links open" : "nav-links"}>
          {NAV_LINKS.map((l) => (
            <li key={l.href}>
              <a href={l.href} onClick={() => setOpen(false)}>
                {l.label}
              </a>
            </li>
          ))}
        </ul>

        <div className="nav-right">
          <Button
            className="nav-toggle"
            type="text"
            aria-label={open ? "收起导航" : "展开导航"}
            aria-expanded={open}
            aria-controls="nav-links"
            icon={<MenuOutlined />}
            onClick={() => setOpen((v) => !v)}
          />
          <RepoBadge compact />
        </div>
      </div>
    </nav>
  );
}
