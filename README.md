<div align="center">

# cookie-skills

**Browser login sessions as AI-agent superpowers — cookies are decrypted and injected inside the local tool process, and never pass through the agent**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/Node-%E2%89%A5%2022.18-339933.svg)
![Dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg)
![SDK](https://img.shields.io/badge/SDK-100%20languages-orange.svg)
![Platform](https://img.shields.io/badge/platform-macOS-lightgrey.svg)

**English** · [简体中文](README.zh-CN.md)

</div>

Let your AI agents reuse the **saved login sessions** of the browsers on this Mac to make HTTP requests: cookies are decrypted inside the tool process and injected with per-request domain scoping — **the agent only gets the response**. By default it never sees any cookie name or value, and nothing lands in logs or leaves the process. Explicitly exporting cookie values remains available, but only when the user asks for it.

📣 **Product site:** [cookie-skills 官网](https://vibe-coding-labs.github.io/cookie-skills/) — what the tool is, which problems it closes, and the seven invariants that make up its data-compliance story (each one traceable to [docs/security.md](read-cookies/docs/security.md)). Built and deployed by [`.github/workflows/website.yml`](.github/workflows/website.yml) on every push to `main` that touches `website/`.

## Install

**Claude Code (plugin marketplace):**

```
/plugin marketplace add vibe-coding-labs/cookie-skills
/plugin install read-cookies@cookie-skills
```

or from your terminal:

```bash
claude plugin marketplace add vibe-coding-labs/cookie-skills
claude plugin install read-cookies@cookie-skills
```

The `read-cookies` skill is then available in Claude Code (namespaced `/read-cookies:read-cookies`), pointing the agent at the local CLI — no copy-pasting docs.

**Manual (any agent):** clone this repo and call the CLI directly — nothing to install beyond Node ≥ 22.18 (DuckDB analytics for the audit trail is an optional add-on):

```bash
git clone https://github.com/vibe-coding-labs/cookie-skills.git
cd cookie-skills/read-cookies
node src/cli.ts send --url https://api.github.com/user
```

## Table of contents

- [Website](#website)
- [Feature overview](#feature-overview)
- [Quick start](#quick-start)
- [Security model: cookies never pass through the agent](#security-model-cookies-never-pass-through-the-agent)
- [Credential governance (platform features)](#credential-governance-platform-features)
- [Documentation](#documentation)
- [How it works](#how-it-works)
- [Development](#development)
- [Security scanning](#security-scanning)
- [License](#license)

## Website

The landing site lives in [`website/`](website) — Vite + React 19 + Ant Design 6, TypeScript strict, self-contained (no CDN, no web font, no external request of any kind; `npm run build` ends with a guard that scans the built output and fails on any remote reference). Published at <https://vibe-coding-labs.github.io/cookie-skills/>.

GitHub Pages for a **private** repository requires a Pro/Enterprise plan, so the workflow probes the Pages API before deploying: if Pages is unavailable it fails that job with the API's own message and keeps the built site as the `website-dist` artifact, instead of pretending to deploy. The repository is public today, so the probe passes and the deploy runs; should it ever go private again, the same three remedies apply — make it public, publish `website/dist` to a public repository, or upgrade the plan and re-run the workflow.

```bash
cd website
npm ci
npm run dev      # local preview on 127.0.0.1
npm run build    # typecheck + vite build + zero-external guard
```

## Feature overview

| | |
|---|---|
| **Browser coverage** | 11 Chromium-based browsers (Chrome / Chrome Beta / Edge / Brave / Chromium / Arc / Opera / OperaGX / Vivaldi / Yandex / CocCoc, keychain decryption) + Firefox (plaintext) + Safari (`binarycookies` parsing) — 13 in total |
| **Zero required dependencies** | Cookie reading/injection uses Node ≥ 22.18 built-ins only (`node:sqlite` / `node:crypto` / `node:http`); the optional DuckDB analytics copy of the audit trail needs `npm install` (see `storage status`) |
| **SDKs for 100 languages** | `sdk/` ships 59 native-HTTP + 41 curl-fallback clients, all standard-library only, for talking to the resident API; 8 of them verified against a real daemon on this machine |
| **Two form factors** | `send` for one-shot proxied requests; `serve` for a resident local HTTP API callable from any language, plus an MCP server so MCP-native agents need zero code |
| **Credential governance** | Domain policies, scoped tokens, audit log, session check, localStorage credential injection, encrypted portable credential store, session keepalive |
| **Local isolation** | The daemon listens on 127.0.0.1 only; its bearer token is generated at `~/.read-cookies/token` (0600) |

## Quick start

```bash
cd read-cookies

# Option 1: one-shot proxy — agent passes a URL, cookies are injected in-process,
# only the response comes back
node src/cli.ts send --url https://api.github.com/user

# Option 2: resident local API — call it from any language (SDKs in sdk/)
node src/cli.ts serve &
python3 sdk/python/read_cookies_client.py request --url https://api.github.com/user

# Option 3: MCP-native agents — three tools, no glue code
node src/cli.ts mcp

# Helpers: probe / count (no decryption, no keychain prompt)
node src/cli.ts list
node src/cli.ts cookies --browser chrome --domain github.com --count

# Explicit value export (only when the user explicitly asks; values are
# masked unless --reveal is passed, and --reveal asks the user to type "yes"
# in a terminal — scripted/agent sessions are refused unless they pass --yes)
node src/cli.ts cookies --browser chrome --domain github.com --format header --reveal
```

## Security model: cookies never pass through the agent

```
Agent ──(URL/method/body)──▶ read-cookies ──(cookies injected)──▶ Target site
Agent ◀──(response only)────   ◀─────────────────────────────┘
```

- **Domain-scoped injection**: only cookies matching the target URL's domain suffix are sent (host-only cookies don't go to subdomains, secure cookies don't go over http); redirects are re-matched hop by hop, and `authorization` is dropped on cross-origin redirects;
- **Response stripping**: upstream `Set-Cookie` is discarded (only the count is reported); no endpoint ever returns cookie names or values;
- **Echo scrubbing (default on, caller decides)**: every value injected during a request is registered in-process, and the response is scanned for those literal values before it reaches the agent — body (including base64 at all three byte alignments), response header values, redirect `Location`s and the final URL. Hits are replaced with `[REDACTED:cookie-value]` / `[REDACTED:credential]` and counted into the audit log. When a flow genuinely needs the byte-faithful response, the caller passes `scrubSecrets: false` (or `send --no-scrub`); the opt-out is audited (`scrub=off`) and domain-scoped injection is unaffected. An organization can remove that choice entirely with `policy scrub-required on`: the opt-out is then refused with one shared sentence at **every** entry point (daemon 403, CLI exit 2, MCP tool error), and the refusal is audited as `policy_deny`;
- **Export masked by default**: the `cookies` command prints `redacted(len=N)` unless the user explicitly passes `--reveal` — and revealing is a confirmed act: the terminal asks the user to type `yes`, non-interactive sessions are refused (so an agent cannot self-approve), and every reveal is announced on stderr and written to the audit log;
- **Every entry point gated**: the daemon, the local CLI (`send`/`check`) and the MCP stdio server all evaluate the same policy — deny rules, lockdown (`adminCanProxy=false`), token cookie caps/name allowlists and audit events — so an agent cannot pick a weaker path; `saveTo`/`--output` writes the scrubbed response to disk (raw bytes only via an explicit, audited `--no-scrub`);
- **Local isolation**: the daemon listens on 127.0.0.1 only; its bearer token is auto-generated at `~/.read-cookies/token` (0600).

Full threat model — guarantees, honest limits, and the caller-controlled scrub toggle — in [read-cookies/docs/security.md](read-cookies/docs/security.md).

**Ground rules:**

- Cookies are login credentials: only use this on machines you own or have explicit authorization to use, and comply with local laws. If you explicitly export values, never write them into logs or transmit them externally (values are masked by default; `--reveal` needs the user's typed confirmation).
- Chromium cookie decryption keys live in the macOS keychain; the first read triggers a system authorization prompt that the user must confirm — declining yields metadata only.
- Safari data is protected by macOS TCC; grant "Full Disk Access" to the hosting terminal.

## Credential governance (platform features)

- **Domain policy**: the `policy` subcommand manages deny/allow rules, host+path routing (`policy route add <pattern> <allow|deny> --paths "/api/*"`) and **scoped tokens** (sha256-hashed at rest, plaintext shown once) with expiry, request budgets, rate limits, path scopes (`--paths`), instant rotation and `policy validate` — different agents can hold different domain/_path_ permissions, and `policy.json` hot-reloads without restarting the daemon
- **Tamper-evident audit log**: JSONL on disk (token fingerprint, domain, counts, redactions, request id), query strings force-stripped, 5 MB rotation; a sha256 hash chain over every record with `audit verify` pinpointing edits; **signed anchor + external witness** close the whole-log-rewrite gap: `audit anchor sign` pins head/tail/count under an HMAC key kept at 0600 in the workspace (only its 12-hex fingerprint is ever printed), `audit anchor export` writes a witness file with those three facts and no audit records, and `audit verify` now returns `ok = chain.ok && anchor.ok` with specific statuses (`count-short`, `head-mismatch`, `tail-mismatch`, `sig-mismatch`, `key-missing`, `key-replaced`, `anchor-corrupt`); filtered queries by event/host/token/time
- **Session check**: `check` / `POST /v1/check` gives a three-state login verdict with response bodies force-redacted
- **localStorage credentials**: `keys` lists key names (no values), `send --auth-key` injects a localStorage token as a Bearer header (likewise never leaves the process)
- **Portable credential stores**: `export/import` (AES-256-GCM + scrypt; export requires `--confirm`); imported stores become daemon injection sources, with `--merge skip|replace` conflict policy, named stores (`--store <name>`, injectable by the daemon via `serve --store`), master-key rotation (`store rotate-key`) and an admin-only Prometheus `/v1/metrics` endpoint (status classes, denials, redactions, latency percentiles — no hosts, no URLs)
- **Keepalive**: `keepalive` refreshes sessions on a schedule with exponential backoff on failure; every run lands in a per-job execution history (`keepalive history`), and failure alerts page a webhook or command on the ok→fail transition and every Nth consecutive failure, with a configurable cooldown window to stop alert storms
- **MCP server**: `node src/cli.ts mcp` — the `proxy_request / count / check` tools, so MCP-native agents need zero code; lockdown (`adminCanProxy=false`) stops proxy/check and policy cookie defaults (`--max-cookies` / `--cookie-names`) constrain injection here too
- **Lifecycle**: `status/stop` (pid file), `install-service` (LaunchAgent, survives reboots)

## Documentation

| Document | Contents |
|---|---|
| [read-cookies/SKILL.md](read-cookies/SKILL.md) | Agent-facing skill guide: three usage patterns, subcommands, recommended workflow |
| [read-cookies/docs/api.md](read-cookies/docs/api.md) | Resident API reference: endpoints, auth, request/response fields, known limits |
| [read-cookies/docs/security.md](read-cookies/docs/security.md) | Threat model: enforced invariants, honest limits, how to verify |
| [read-cookies/sdk/SDK_INDEX.md](read-cookies/sdk/SDK_INDEX.md) | Index of the 100-language SDKs with runtime-verified marks |
| [README.zh-CN.md](README.zh-CN.md) | 简体中文版说明 |

## How it works

Reading paths borrowed from [HackBrowserData](https://github.com/moonD4rk/HackBrowserData):

| Browser | Storage | Encryption | How it's read |
|---|---|---|---|
| Chromium family | `<profile>/Network/Cookies` (SQLite) | v10 = AES-128-CBC | Keychain "Safe Storage" → PBKDF2-HMAC-SHA1(saltysalt, 1003, 16B) → AES-CBC (IV = 16×0x20); Chrome 130+ strips a leading 32-byte `SHA256(host)` from the plaintext |
| Firefox | `Profiles/*/cookies.sqlite` | none | Reads `moz_cookies` directly |
| Safari | `Cookies.binarycookies` | none | Hand-rolled binary parser |

Browser databases are locked while running, so the DB + WAL/SHM files are copied to a temp directory before querying; `node:sqlite` returns timestamp columns (>2^53) as bigint, and epoch conversion is done in bigint space.

## Development

```bash
cd read-cookies
npm install        # dev dependencies only: typescript/@types/node
npm run typecheck  # tsc --noEmit
npm test           # node --test
npm run lint:sdk   # validate 100-language SDK inventory/marking consistency
npm run verify:sdk # live-verify SDKs against a real daemon where a toolchain exists
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs everything that does not need macOS on Linux: `test-linux` (ubuntu-24.04, Node 24.x) does typecheck + the full suite + SDK lint + docs freshness + conformance; `node-floor` proves the same suite on the advertised Node 22.18.0 minimum; `verify-linux` live-drives the SDKs against a real daemon for every language whose toolchain the runner has. The macOS job (`verify-macos`, typecheck + suite + live SDK verification against the keychain/Safari-container paths) exists but is **dispatch-only**: the org is on the free plan (2,000 included minutes a month, macOS billed 10×), a December 2026 matrix exhausted that quota, and since then GitHub cancels every macOS job of every run in its first second — a job that cannot start still marks the run red, so it is run by hand once the quota is restored.

## Security scanning

Every push and pull request runs [`.github/workflows/secret-scan.yml`](.github/workflows/secret-scan.yml): [gitleaks](https://github.com/gitleaks/gitleaks) 8.28.0 over the **full git history** with the repository's [`.gitleaks.toml`](.gitleaks.toml). The config keeps every default rule and only allow-lists two test fixtures by file **and** literal (the jwt.io sample token in `test/platform2.test.ts`, a synthetic `s3cr3t-` cookie value in `test/platform19.test.ts`) — a real credential anywhere else still fails the build. The pre-publication audit of all 37 commits is recorded in [`docs/audits/2026-12-29-public-repo-secret-audit.md`](docs/audits/2026-12-29-public-repo-secret-audit.md).

## License

[Apache-2.0](LICENSE)
