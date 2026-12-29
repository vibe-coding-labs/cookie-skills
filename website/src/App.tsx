import { useEffect, useMemo, useState } from "react";
import { ConfigProvider, type ThemeConfig } from "antd";
import zhCN from "antd/locale/zh_CN";
import { antdTheme, PALETTES, preferredScheme, type ColorScheme } from "./theme";
import { ThemeContext } from "./components/ThemeContext";
import { Nav } from "./components/Nav";
import { Hero } from "./components/Hero";
import { What } from "./components/What";
import { Problems } from "./components/Problems";
import { Compliance } from "./components/Compliance";
import { Start } from "./components/Start";
import { Faq } from "./components/Faq";
import { Footer } from "./components/Footer";

const LIGHT_QUERY = "(prefers-color-scheme: light)";

export function App() {
  const [scheme, setScheme] = useState<ColorScheme>(preferredScheme);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(LIGHT_QUERY);
    const onChange = () => setScheme(mq.matches ? "light" : "dark");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // CSS custom properties drive the hand-written rules; they flip with the
  // OS setting, and every inline style reads them via var(--x).
  useEffect(() => {
    const p = PALETTES[scheme];
    const root = document.documentElement;
    root.style.setProperty("--bg", p.bg);
    root.style.setProperty("--surface", p.surface);
    root.style.setProperty("--surface-alt", p.surfaceAlt);
    root.style.setProperty("--border", p.border);
    root.style.setProperty("--text", p.text);
    root.style.setProperty("--text-muted", p.textMuted);
    root.style.setProperty("--accent", p.accent);
    root.style.setProperty("--accent-dim", p.accentDim);
    root.style.setProperty("--warn", p.warn);
    root.style.setProperty("--danger", p.danger);
    root.style.setProperty("--code-bg", p.codeBg);
    root.style.setProperty("--code-fg", p.codeFg);
    root.style.setProperty("--code-comment", p.codeComment);
    root.style.setProperty("--code-string", p.codeString);
    root.style.setProperty("--grid", p.grid);
    root.style.colorScheme = scheme;
    root.dataset.theme = scheme;
  }, [scheme]);

  const theme = useMemo(() => antdTheme(scheme) as ThemeConfig, [scheme]);
  const value = useMemo(() => ({ scheme, p: PALETTES[scheme] }), [scheme]);

  return (
    <ThemeContext.Provider value={value}>
      <ConfigProvider theme={theme} locale={zhCN}>
        <Nav />
        <Hero />
        <main>
          <What />
          <Problems />
          <Compliance />
          <Start />
          <Faq />
        </main>
        <Footer />
      </ConfigProvider>
    </ThemeContext.Provider>
  );
}
