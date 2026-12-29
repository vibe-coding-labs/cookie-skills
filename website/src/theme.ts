import { theme as antdThemeApi, type ThemeConfig } from "antd";

export type ColorScheme = "dark" | "light";

/**
 * Two palettes, one shape. Dark is the identity (the page is read next to the
 * CLI it describes), light exists so the site follows the reader's OS setting
 * instead of fighting it. Both use a single teal accent for
 * "this is safe / verified" and a warning amber for "this needs your
 * confirmation". No decorative gradients, no glassmorphism.
 */
export interface Palette {
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  text: string;
  textMuted: string;
  accent: string;
  accentDim: string;
  warn: string;
  danger: string;
  codeBg: string;
  codeFg: string;
  codeComment: string;
  codeString: string;
  grid: string;
}

export const PALETTES: Record<ColorScheme, Palette> = {
  dark: {
    bg: "#0b0f14",
    surface: "#11161d",
    surfaceAlt: "#161c24",
    border: "#232c38",
    text: "#e6edf3",
    textMuted: "#93a1b1",
    accent: "#2dd4a7",
    accentDim: "#1d8f72",
    warn: "#e3a13a",
    danger: "#e35d5d",
    codeBg: "#0d1218",
    codeFg: "#c9d6e2",
    codeComment: "#61708a",
    codeString: "#d7b26a",
    grid: "rgba(35, 44, 56, 0.32)",
  },
  light: {
    bg: "#f6f8fa",
    surface: "#ffffff",
    surfaceAlt: "#eef2f6",
    border: "#d6dee7",
    text: "#101820",
    textMuted: "#54636f",
    accent: "#0b7a61",
    // dim is the small-text variant (12px step numbers, source citations):
    // #12a184 on #f6f8fa is 3.25:1, below AA; this is 4.7:1 and still reads
    // as the same teal against the light surface.
    accentDim: "#0d7d64",
    warn: "#8a5a00",
    danger: "#b02f2f",
    codeBg: "#f0f4f8",
    codeFg: "#1d2a35",
    codeComment: "#6b7b8c",
    codeString: "#8a5b00",
    grid: "rgba(16, 24, 32, 0.10)",
  },
};

/** Stand-in for `var(--x)` in inline styles, which antd components accept. */
export const VARS = {
  surface: "var(--surface)",
  surfaceAlt: "var(--surface-alt)",
  border: "var(--border)",
  textMuted: "var(--text-muted)",
  accent: "var(--accent)",
  warn: "var(--warn)",
  danger: "var(--danger)",
} as const;

/** The theme the OS prefers, as far as the browser will say. */
export function preferredScheme(): ColorScheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function antdTheme(scheme: ColorScheme): ThemeConfig {
  const p = PALETTES[scheme];
  return {
    algorithm: scheme === "light" ? antdThemeApi.defaultAlgorithm : antdThemeApi.darkAlgorithm,
    token: {
      colorPrimary: p.accent,
      colorBgBase: p.bg,
      colorBgContainer: p.surface,
      colorBgElevated: p.surfaceAlt,
      colorBorder: p.border,
      colorText: p.text,
      colorTextSecondary: p.textMuted,
      colorWarning: p.warn,
      colorError: p.danger,
      borderRadius: 10,
      // system-font stack only: the site must not fetch any web font
      fontFamily:
        "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', Roboto, Helvetica, Arial, sans-serif",
      fontSize: 15,
      // 400 / 500 / 600 only, and no 700 heading step: a fourth weight reads as
      // a different typeface, not a stronger emphasis
      fontWeightStrong: 600,
      lineHeight: 1.6,
      wireframe: false,
    },
    components: {
      Card: { colorBgContainer: p.surface, borderRadiusLG: 14 },
      Tabs: { itemSelectedColor: p.accent, inkBarColor: p.accent },
      Steps: { colorPrimary: p.accent },
      Tag: { borderRadiusSM: 6 },
      // white-on-teal reads at 2.5:1; use the dark ink the palette was tuned for
      Button: { primaryShadow: "none", primaryColor: scheme === "dark" ? p.bg : "#ffffff" },
    },
  };
}
