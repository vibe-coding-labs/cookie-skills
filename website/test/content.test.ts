import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COMPLIANCE,
  FAQ,
  FEATURE_FACTS,
  HERO,
  LIMITS,
  PROBLEMS,
  PROBLEMS_PUNCH,
  SECTIONS,
} from "../src/content/site.ts";

/**
 * Copy rules the site promises in site.ts's header comment. They exist so the
 * "the page says too much" fix cannot quietly regress: a longer paragraph
 * fails the build's test run, not a reviewer's memory.
 */

/** Split on terminal punctuation (Chinese and ASCII). A "——" dash is not a stop. */
function sentences(text: string): string[] {
  return text
    .split(/[。！？!?]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const atMost = (n: number, text: string, where: string) =>
  assert.ok(
    sentences(text).length <= n,
    `${where} 应为 ≤${n} 句，实际 ${sentences(text).length} 句：${text}`,
  );

test("首屏正文不超过 2 句", () => {
  atMost(2, HERO.lede, "HERO.lede");
});

test("首屏主张点名「大模型的上下文里没有 Cookie 明文」，且不超过 2 句", () => {
  atMost(2, HERO.claim, "HERO.claim");
  assert.match(
    HERO.claim,
    /大模型.{0,8}上下文.{0,8}(没有|不含|不带).{0,4}Cookie\s*明文/,
    `HERO.claim 必须点名「大模型的上下文里没有 Cookie 明文」，实际：${HERO.claim}`,
  );
});

test("首屏三条特色事实：带 docs/security.md 章节与 test/ 测试文件", () => {
  assert.equal(FEATURE_FACTS.length, 3, "首屏特色事实应为 3 条");
  for (const f of FEATURE_FACTS) {
    atMost(1, f.detail, `FEATURE_FACTS[${f.title}].detail`);
    assert.match(
      f.source,
      /^docs\/security\.md §\d+[a-z]?(、§\d+[a-z]?)*$/,
      `FEATURE_FACTS[${f.title}].source 应形如「docs/security.md §N」，实际：${f.source}`,
    );
    assert.match(f.tests, /test\//, `FEATURE_FACTS[${f.title}].tests 应列出测试文件`);
  }
  // the three facts cite distinct sections — three different mechanisms
  const sections = FEATURE_FACTS.flatMap((f) => f.source.match(/§\d+/g) ?? []);
  assert.equal(new Set(sections).size, 3, "三条事实应分别对应 docs/security.md 的不同章节");
});

test("每个 section 正文不超过 2 句", () => {
  for (const [name, copy] of Object.entries(SECTIONS)) {
    atMost(2, copy.intro, `SECTIONS.${name}.intro`);
  }
});

test("七条不变式：每条只有一句结论，且带 docs/security.md 章节与测试文件", () => {
  assert.equal(COMPLIANCE.length, 7, "不变式应为 7 条");

  for (const point of COMPLIANCE) {
    atMost(1, point.claim, `COMPLIANCE.${point.key}.claim`);
    assert.match(
      point.source,
      /^docs\/security\.md §\d+[a-z]?(、§\d+[a-z]?)*$/,
      `COMPLIANCE.${point.key}.source 应形如「docs/security.md §N」，实际：${point.source}`,
    );
    assert.match(point.tests, /test\//, `COMPLIANCE.${point.key}.tests 应列出测试文件`);
    assert.ok(point.mechanism.length >= 3, `COMPLIANCE.${point.key}.mechanism 明细至少 3 条`);
  }

  // every invariant cites a distinct section: the doc is checkable one-to-one
  const sections = COMPLIANCE.flatMap((p) => p.source.match(/§\d+/g) ?? []);
  assert.ok(new Set(sections).size >= 6, "七条不变式应覆盖 docs/security.md 的不同章节");
});

test("问题卡片每条正文与症状各不超过 1 句", () => {
  for (const p of PROBLEMS) {
    atMost(1, p.body, `PROBLEMS[${p.title}].body`);
    atMost(1, p.symptom, `PROBLEMS[${p.title}].symptom`);
  }
  atMost(2, PROBLEMS_PUNCH, "PROBLEMS_PUNCH");
});

test("FAQ 不超过 5 条，每条答案不超过 2 句", () => {
  assert.ok(FAQ.length <= 5, `FAQ 应为 ≤5 条，实际 ${FAQ.length} 条`);
  for (const f of FAQ) {
    assert.ok(f.q.length > 0, "FAQ 问题不能为空");
    atMost(2, f.a, `FAQ[${f.q}].a`);
  }
});

test("诚实的上限是列表形式，至少 3 条，且点名审计链不是不可篡改", () => {
  assert.ok(LIMITS.length >= 3, `LIMITS 应至少 3 条，实际 ${LIMITS.length} 条`);
  assert.ok(
    LIMITS.some((l) => l.includes("不可篡改")),
    "LIMITS 必须说明审计链不是「不可篡改」",
  );
});

test("section 标签是中文，不再出现全大写英文 eyebrow", () => {
  for (const [name, copy] of Object.entries(SECTIONS)) {
    assert.ok(
      !/[A-Z]{2,}/.test(copy.eyebrow),
      `SECTIONS.${name}.eyebrow 不应含全大写英文：${copy.eyebrow}`,
    );
  }
});
