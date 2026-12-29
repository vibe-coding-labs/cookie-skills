# 官网视觉系统：从设计 skill 到可自动校验的规则

- 日期：2026-12-29
- 范围：`website/src/styles.css`、`website/src/theme.ts`、`website/src/components/*`
- 对应 goal 任务：T3「按 UI 设计 skills 迭代视觉」、T4「375/768/1280 响应式与可访问性实测」

## 为什么写这份

官网上「字太多」只是表层问题。真正让页面看起来像模板的是几类默认痕迹：全大写宽字距的小标签、`A · B · C` 中缀点、第四种字重、13.5/14.5/16.5 这种半像素字号阶梯、卡片堆同一款阴影。这轮把它们一次性清掉，并且**把规则写成测试**——`website/test/design.test.ts` 会在 `npm test` 里失败，而不是靠下一个人记得。

## 采用的规则（来源：本地 UI 设计 skills）

| 维度 | 规则 | 落地方式 |
| --- | --- | --- |
| 排版 | 字重只有 400 / 500 / 600；无 <12px 文本；字号阶梯 12/13/14/15/16/17/18/36/60 | `styles.css` 声明 + `test/design.test.ts` 断言；`theme.ts` 设 `fontWeightStrong: 600`，让 antd 标题不再产出 700 |
| 间距 | 4 / 8pt 网格；`padding/margin/gap` 的 px 值必须 ≤8 或为 4 的倍数 | `test/design.test.ts` 逐条扫描声明 |
| 层级 | 不用 `box-shadow`，深度靠 1px 边框 + 表面色差 | 测试禁止 `styles.css` 出现 `box-shadow`；已实测全站仅剩 antd 自带的 0.01/0.04 alpha 阴影 |
| 动效 | 只动 `transform/opacity/颜色`，时长取 100/150/200/300ms；尊重 `prefers-reduced-motion` | 测试校验 `transition` 不含 `all`、时长在白名单、存在 reduced-motion 规则 |
| 文案形态 | 无全大写、无宽字距 eyebrow（改中文 sentence case）、无 `·` 中缀串 | 测试禁止 `text-transform: uppercase` 与 `letter-spacing > 0.04em`；`grep '·' src/` 为空 |
| 配色 | 深色为主身份、浅色跟随系统；单个 teal 表「安全」，amber 表「需确认」 | `theme.ts` 的 `PALETTES`；对比度实测见下表 |

## 实测数据（Playwright，Chromium 1260，2026-12-29）

字重与字号（1280 宽，深色 / 浅色两套一致）：

```
weights: ["400","500","600"]   sizes: [12,13,14,15,16,17,18,36,60]   sub-12px text: 0
```

对比度（WCAG 相对亮度，正文/次正文 vs `body` 背景）：

| 档位 | 次正文（hero-lede / fact-detail / flow-d / foot） | 强调正文（point claim） | 结论 |
| --- | --- | --- | --- |
| 深色 | 7.30:1 | 16.27:1 | ≥4.5:1 ✓ |
| 浅色 | 5.82:1 | 16.81:1 | ≥4.5:1 ✓ |

横向溢出（`scrollWidth == clientWidth`）：

| 宽度 | 深色 | 浅色 |
| --- | --- | --- |
| 375 | 375 == 375 | 375 == 375 |
| 768 | 768 == 768 | — |
| 1280 | 1280 == 1280 | 1280 == 1280 |

动效目前只有两处：repo 徽标的 `border-color/color` 与 star 计数的 `opacity`，均为 150ms，`ease-out`，`prefers-reduced-motion` 下置空。

## 这轮改了什么（可复核）

- `Repairs/structure`：`styles.css` 补 `hero / hero-grid / fact / punch / point-toggle / point-mechanism / start-grid / flow / faq / limits / foot-links` 规则；`.split` 上移 40px 与文案拉开节奏；窄屏（≤480px）收紧 hero/section 纵向 padding。
- `eyebrow` 从 mono + `uppercase` + `0.12em` 改为 13px / 500 / 中文标签（「它是什么」「为什么需要」「如何保证」「开始使用」「常见问题」）。
- 半像素字号归整：12.5→13、13.5→14、14.5→15、16.5→16；正文小字（flow-d、symptom、pane-head、point-toggle）从 13 提到 14。
- 间距归整：`padding: 8px 14px`→`8px 16px`、`16px 18px`→`16px 20px`、`20px 22px`→`20px 24px`、`padding-left: 10px`→`12px`、`margin: 0 0 14px`→`16px` 等；`gap: 10px`→`12px`。
- Footer 与 `problems` 的 `·` 中缀串拆开；「共同点：」从内联 `<strong>` 改成 `.punch-lead`（500 字重），不再引入 700。
- 新增 `website/test/design.test.ts`（8 个断言：字号下限、字重白名单、间距网格、禁手写阴影、动效属性/时长、reduced-motion、无全大写）。

## 遗留与下一次

- antd 自带的两处阴影（按钮 `0px 2px 0px rgba(255,255,255,0.04)`、Segmented 选中态）alpha 均 <0.08，符合「浅阴影」阈值，未覆盖；若以后要彻底零阴影，需在 `theme.ts` 的 `components.Button/Segmented` 里各加一条。
- 点击目标：`.point-toggle` 44px 已达标；footer 链接 32px 为文字链接，按 WCAG 2.5.8（AA 最低 24px）达标，未强行拉到 44px。
- 后续若要动 hero 的网格背景，注意它是 CSS gradient（`--grid`），不要换成图片。
