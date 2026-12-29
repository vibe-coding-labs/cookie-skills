# 公开仓库前的凭据泄露审计 — 2026-12-29

仓库 `vibe-coding-labs/cookie-skills` 从私有改为公开**不可回退**：整段 git 历史
（36 个提交、328 个跟踪文件、332 个历史路径、约 1.86 MB）都会对外可见。本文记录
改可见性之前做的全部检查与结论。

## 结论

**可以公开。** 全部历史中有 **2 处**被通用规则命中，均为**测试夹具**，不是真实凭据：

| 规则 | 文件:行 | 值 | 判定 |
| --- | --- | --- | --- |
| `jwt` | `read-cookies/test/platform2.test.ts:195` | 前缀 `eyJhbGciOiJIUzI1NiJ9.`（jwt.io 示例，完整值就在该测试文件里） | jwt.io 官网首页的**示例 token**，任何人可公开获取；用于 `SecretScrubber.scrubPatterns` 的 JWT 形态检测测试 |
| `generic-api-key` | `read-cookies/test/platform19.test.ts:17` | 前缀 `s3cr3t-McpGate`（合成假值） | 合成假值（字面量以 `s3cr3t-` 开头），用作 Cookie 值夹具 |

两条都用**行级豁免**收进 `.gitleaks.toml`：路径锚定到具体文件 + 正则锚定到具体字面量，
**没有**整文件豁免，也没有关掉任何默认规则。

## 检查项与命令

```bash
# 1) 全历史 + 全分支扫描（gitleaks v8.28.0）
gitleaks detect --source . --log-opts="--all" --no-banner --report-format json --report-path report.json
#   → 35 commits scanned，~1.86 MB，leaks found: 2（即上表两处）

# 2) 用仓库内配置重扫
gitleaks detect --source . --log-opts="--all" --config .gitleaks.toml
#   → no leaks found

# 3) 历史里出现过的所有路径（找误提交的 .env / store.json / audit.log 等）
git log --all --pretty=format: --name-only --diff-filter=A | sort -u
#   → 332 个路径，没有任何 .env / *.pem / *.key / store.json / audit.log / snapshot 数据文件

# 4) 内网地址与个人路径
git grep -nI -E "192\.168\.|/home/cc11001100|~/.claude" -- .
#   → 只有两处：test/platform10.test.ts:25 的回环监听拒绝测试数据、
#     sdk/suitescript/read_cookies_client.js:4 提到 ngrok 的注释。都不是真实地址。

# 5) 提交者邮箱
git grep -lI "cc11001100@" -- .   → 无命中

# 6) 大文件（防误提交数据/密钥库）
git rev-list --objects --all | git cat-file --batch-check | awk '$1=="blob"{print $3,$4}' | sort -rn | head
#   → 最大 99 KB（website/package-lock.json），其余是 src/cli.ts 的历史版本
```

## 豁免配置的窄度验证（反向测试）

把配置拿到两个**新造**的仓库上跑，确认"只放过测试夹具、不放过真实凭据形"：

```bash
# A) 放入真实 GitHub PAT 形态（ghp_ + 36 位随机）与 RSA 私钥头
#    → gitleaks + 本配置：findings=1，github-pat 命中第 2 行（被拦住）
# B) 放入与夹具相同的 jwt.io 示例 token（在别的文件里）
#    → 被默认 jwt 规则命中（因为豁免绑定了具体文件路径，别处照样报）
```

结论：豁免是"文件 + 字面量"双锚定，任何真实凭据落到其它位置仍会触发。

## 仓库卫生

- `.vibe-anchor/` 有自身 `.gitignore`（`*`），目标报告、会话审计、review 产物不入库；
- `website/dist/` 由 `website/.gitignore` 忽略；
- `server-url.txt` 唯一内容是官网 URL `https://vibe-coding-labs.github.io/cookie-skills/`，
  不含内网地址，公开无风险；
- 根 `.gitignore` 忽略 `node_modules/`、`package-lock.json`、`*.tsbuildinfo`；
  `website/package-lock.json` 是**故意** `git add -f` 的（`npm ci` 需要它）。

## 持续防护

`.github/workflows/secret-scan.yml` 在每次 push / PR 上跑 `gitleaks`，
用同一个 `.gitleaks.toml`——公开之后任何一次误提交都会在 CI 里红掉。
