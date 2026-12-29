import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * Design-system rules from the local UI skills (typography, spacing,
 * colour-palette, motion, frontend-design), enforced against styles.css so a
 * later edit cannot quietly reintroduce 11px text, a fourth weight, an
 * off-grid padding or a wide letter-spaced all-caps label.
 */

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "..", "src", "styles.css"), "utf8");

/** every declaration of a property, as raw values */
function decls(prop: string): string[] {
  const re = new RegExp(`\\b${prop}:\\s*([^;{}]+);`, "g");
  return [...css.matchAll(re)].map((m) => m[1].trim());
}

/** ordered px numbers inside a value, ignoring keywords and percentages */
function px(value: string): number[] {
  return [...value.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
}

const ALLOWED_WEIGHTS = new Set(["400", "500", "600"]);
const SPACING_PROPS = ["padding", "padding-top", "padding-right", "padding-bottom", "padding-left", "margin", "margin-top", "margin-right", "margin-bottom", "margin-left", "gap", "row-gap", "column-gap"];

test("字号不低于 12px", () => {
  const sizes = decls("font-size");
  assert.ok(sizes.length > 0, "styles.css 应当声明字号");
  for (const v of sizes) {
    for (const n of px(v)) assert.ok(n >= 12, `font-size ${v} 小于 12px`);
  }
});

test("字重只用 400/500/600", () => {
  const weights = decls("font-weight");
  for (const v of weights) {
    const n = v.trim();
    assert.ok(ALLOWED_WEIGHTS.has(n) || n === "inherit", `font-weight ${v} 不在 400/500/600 内`);
  }
});

test("间距落在 4 的倍数（小于 8px 的微调除外）", () => {
  for (const prop of SPACING_PROPS) {
    for (const v of decls(prop)) {
      if (v.includes("auto") || v.includes("%")) continue;
      for (const n of px(v)) {
        assert.ok(n === 0 || n < 8 || n % 4 === 0, `${prop}: ${v} 的 ${n}px 不在 4 的倍数上`);
      }
    }
  }
});

test("不用手写投影：层级靠 1px 边框", () => {
  assert.deepEqual(decls("box-shadow"), [], "styles.css 不应声明 box-shadow");
});

test("动效只动 transform/opacity/颜色，时长取自 100/150/200/300ms", () => {
  const props = decls("transition-property").flatMap((v) => v.split(",").map((s) => s.trim()));
  const allowed = new Set(["transform", "opacity", "color", "border-color", "background-color", "background", "outline-color", "none"]);
  for (const p of props) assert.ok(allowed.has(p), `transition-property 含 ${p}`);

  for (const v of decls("transition")) {
    assert.ok(!v.includes("all"), `transition 不应写 all：${v}`);
    const ms = [...v.matchAll(/(\d+)ms/g)].map((m) => Number(m[1]));
    for (const n of ms) assert.ok([100, 150, 200, 300].includes(n), `时长 ${n}ms 不在 100/150/200/300`);
  }
});

test("尊重 reduced-motion", () => {
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, "缺少 reduced-motion 规则");
});

test("没有全大写、宽字距的 eyebrow", () => {
  assert.ok(!/text-transform:\s*uppercase/i.test(css), "styles.css 不应使用 text-transform: uppercase");
  for (const v of decls("letter-spacing")) {
    const em = v.match(/^([-+]?\d+(?:\.\d+)?)em$/);
    if (em) assert.ok(Math.abs(Number(em[1])) <= 0.04, `letter-spacing ${v} 过宽`);
  }
});

test("触控目标：segmented 的标签至少 32px 高（加上外层 4px 内边距到 40px）", () => {
  const label = css.match(/\.start-code .ant-segmented .ant-segmented-item-label\s*\{([^}]+)\}/);
  assert.ok(label, "缺少 segmented 标签的尺寸规则，antd small 默认只有 20px 高");
  const heights = px(label![1]).filter((n) => n >= 24);
  assert.ok(heights.length > 0 && Math.min(...heights) >= 32, "segmented 标签高度不足 32px");
  const track = css.match(/\.start-code .ant-segmented\s*\{([^}]+)\}/);
  assert.ok(track, "缺少 segmented 轨道的内边距规则");
  assert.match(track![1], /padding:\s*4px/, "segmented 轨道需要 4px 内边距，把 32px 标签推到 40px");
});

test("锚点跳转不让标题被截在视口顶上", () => {
  // .section is declared more than once (.section plus the @media variants);
  // the base rule must carry the margin so anchor jumps never hide a heading.
  // With the 56px sticky nav the margin has to clear the bar, not just 16px.
  const blocks = [...css.matchAll(/\.section\s*\{([^}]+)\}/g)].map((m) => m[1]);
  assert.ok(blocks.length > 0, "缺少 .section 规则");
  const margins = blocks.map((b) => b.match(/scroll-margin-top:\s*(\d+)px/)).filter(Boolean).map((m) => Number(m![1]));
  assert.ok(margins.length > 0, "每个 section 带 id，被 #compliance 等锚点命中时需要 scroll-margin-top");
  assert.ok(Math.min(...margins) >= 72, `scroll-margin-top ${Math.min(...margins)}px 小于 72px（56px 导航 + 16px 余量）`);
});

test("导航栏是 sticky 且有自己的高度，徽标贴右端", () => {
  const nav = css.match(/\.nav\s*\{([^}]+)\}/);
  assert.ok(nav, "缺少 .nav 规则");
  assert.match(nav![1], /position:\s*(sticky|fixed)/, "导航栏需要 sticky/fixed");
  assert.match(nav![1], /height:\s*56px/, "导航栏高度应为 56px（与 scroll-margin-top 对应）");
  assert.match(css, /\.nav-right\s*\{[^}]*padding-right:\s*8px/, "右侧控件组需要 8px 右内边距，让徽标贴屏幕角落");
  assert.match(css, /\.repo-badge\.compact/, "缺少导航内紧凑徽标的样式");
  assert.match(css, /@media\s*\(max-width:\s*900px\)[\s\S]*\.nav-toggle\s*\{[^}]*display:\s*inline-flex/, "≤900px 需要显示菜单按钮（900px 以下五个链接挤不进一条 bar）");
  // Playwright found the badge sitting at the row top (cy 21 vs nav cy 28) until
  // align-self: center + a 44px min-height; the guard keeps it vertically centred.
  assert.match(css, /\.repo-badge\.compact\s*\{[^}]*align-self:\s*center/, "紧凑徽标要垂直居中于导航栏");
  assert.match(css, /\.repo-badge\.compact\s*\{[^}]*min-height:\s*44px/, "紧凑徽标 30px 高需要 44px 触控/居中高度");
});
