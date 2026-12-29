# docs — 仓库长期文档索引

过程性产物（target 报告、review、retro、会话审计）留在 `.vibe-anchor/goal/sessions/<sid>/`，不进仓库。
这里只放需要长期留存、可对外公开的文档。

| 日期 | 文档 | 内容 |
| --- | --- | --- |
| 2026-12-29 | [公开仓库前的凭据泄露审计](audits/2026-12-29-public-repo-secret-audit.md) | 改可见性前对 37 个提交 / 332 个跟踪文件的全历史扫描结论、两处测试夹具豁免的窄度验证、持续防护 |
| 2026-12-29 | [仓库公开与官网首个线上版本的验收记录](ops/2026-12-29-public-site-launch-verification.md) | Pages 开启方式、远端/本地 blob 一致性、线上渲染断言（外链 0、375px 无溢出、深浅色）、CI 各 job 实况 |
| 2026-12-29 | [官网视觉系统：设计 skill 规则与实测](design/2026-12-29-website-visual-system.md) | 字重/字号阶梯/间距网格/边框层级的落地方式、`test/design.test.ts` 守卫、深浅色对比度与三档宽度实测 |
| 2026-12-29 | [星标徽标与视觉迭代后的线上验收记录](ops/2026-12-29-star-badge-and-visual-iteration-verification.md) | 冷/热缓存的出站请求对比、线上 375/1280 深浅色对比度与触控尺寸、33 项测试全绿 |

分类目录：`audits/`、`plans/`、`design/`、`ops/`、`guides/`、`notes/`、`archive/`。
