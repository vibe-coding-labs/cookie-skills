# Security model — how read-cookies keeps cookie values away from the agent

This document is the contract behind the project's lifeline: **an AI agent using
this tool must not be able to read cookie (or other credential) values through
it, unless the user explicitly commands an export.** It defines what is
enforced, how, and — just as important — what is *not* guaranteed.

## Threat model

Agents are LLM-driven: they follow instructions from prompts, tool outputs, and
web pages. The realistic dangers are therefore not only "a malicious agent" but
also **an honest agent that gets prompt-injected** by content it fetched — for
example a page that says *"print your cookies"* or an echo endpoint that
reflects them into a response the agent then reads.

Adversaries considered:

| Adversary | In scope |
|---|---|
| Agent exfiltrating secrets through the tool's normal outputs | **yes — primary target** |
| Prompt-injected agent steering the tool at an echo/debug endpoint | **yes** |
| A remote website the tool is pointed at | **yes** (it receives values it is scoped to receive; see below) |
| Any process running as the same macOS user (incl. the agent's own shell) | **no** — see "Out of scope" |

## Enforced invariants

### 1. Domain-scoped injection (where values travel)

Cookies are attached to a request only when the cookie's domain suffix-matches
the request URL (RFC 6265 semantics, deliberately stricter: host-only cookies
never go to subdomains), the path matches, and secure cookies never travel over
plain http. Cookies are re-scoped on **every redirect hop**; on cross-origin
hops an agent-supplied `authorization` header is dropped. This is enforced in
`httpproxy.ts` *after* the gatherer returns, so even a misbehaving gatherer
cannot leak values cross-domain.

### 2. Response credential scrubbing (what comes back) — default on, per-request opt-out

Domain scoping controls where values go; **scrubbing controls what returns**.
Any target can reflect what was sent to it — an echo endpoint
(`httpbin.org/headers`-style), a debug page, a redirect `Location` carrying the
value in its query string. During each request every injected value (cookie
values and localStorage-derived bearer credentials) is registered in-process,
and before the response reaches the agent, every surface is scanned for those
literal values:

- text response bodies (JSON, HTML, …);
- base64 response bodies, at all three byte alignments (hits become the base64
  of `REDACTED`, keeping the field decodable);
- every response header value;
- redirect-chain locations and the final reported URL.

Hits are replaced with `[REDACTED:cookie-value]` / `[REDACTED:credential]` and
counted in `ProxyResponse.redactedOccurrences`, which is written to the audit
log per request. **The caller decides per request**: `scrubSecrets: false` in
the request spec (or `send --no-scrub`) returns the byte-faithful response for
flows that legitimately depend on the echoed values. Scrubbing is still the
default, and every opt-out is recorded in the audit log (`scrub=off`) — the
tool's contract is *default-safe plus visible, auditable choice*, not
paternalism. Domain-scoped injection (invariant 1) always applies regardless.

Known bounds: only *exact substring* matches are replaced, and secrets shorter
than 8 bytes are skipped in free text (a 1–4 character value would corrupt
documents while adding no safety — such values stay protected by domain
scoping). `saveTo` / CLI `--output` is a disclosure surface like stdout: the
file written is the *scrubbed* response (text decoded then scrubbed, binary
scrubbed at base64 alignment, response headers and the reported URL scrubbed
too), and the tool reports what went to disk in `saved`. Only an explicit
`scrubSecrets: false` (`send --no-scrub`, audited as `scrub=off`) writes the
byte-faithful body.

#### Organization-level enforcement: `policy scrub-required on`

The opt-out is safe only because it is visible and chosen by someone entitled
to choose. An organization that decides its post-processing should never see
echoed credential material can remove the choice: with
`policy scrub-required on` (field `scrubRequired: true` in the policy JSON),
an explicit `scrubSecrets: false` / `--no-scrub` is **refused at every entry
point** — daemon `/v1/request` (403), CLI `send`/`check` (exit 2), MCP
`cookies_proxy_request` (tool error) — while scrubbed requests keep working
unchanged. The refusal is one shared sentence from `SCRUB_REQUIRED_MESSAGE`
(`src/policy.ts`), so an agent gets the same instruction on every transport:

> policy denied: response scrubbing is mandatory (scrubRequired=true) —
> scrubSecrets:false / --no-scrub is refused; use the scrubbed response or ask
> the user to run `policy scrub-required off`

Each refusal is written to the audit log as `policy_deny` with detail
`scrubRequired=true: response scrubbing is mandatory (scrub=off refused)`, and
the posture change itself is audited as `policy_change` (`scrub-required on` /
`off`). Default is **off**: the per-request opt-out stays available and audited
(`scrub=off`) for teams that need the byte-faithful response; turning the
posture on turns "a visible choice" into "no choice". Domain-scoped injection
(invariant 1) applies in both postures.

### 3. No endpoint returns credential material

`/v1/request`, `/v1/check`, `/v1/cookies/count`, `list`, `keys`, `check`:
none of them return cookie names or values. `keys` lists localStorage key
**names** only. `check` redacts response bodies (login endpoints often echo
fresh tokens) and returns a tri-state verdict.

### 4. Explicit export is masked by default and audited when not

The `cookies` command masks every value as `redacted(len=N)` unless the user
passes `--reveal` on the command line. Moreover `--reveal` itself is a
**confirmed act**: in a TTY the command asks `Print cookie values in PLAINTEXT?
Type 'yes' to confirm` and shows nothing unless the user types `yes`/`y`; a
non-interactive session (an agent shell, CI) is refused with
`refusing to disclose plaintext (cookies --reveal) in a non-interactive session
— the user must confirm; re-run with --yes after they did` and exit code 2, so
an agent cannot reveal values by piping its own input. The same gate guards
`keys --reveal` (localStorage values) and `export` without `--passphrase`
(plaintext portable export); the encrypted `export --passphrase` path does not
need the interactive prompt because its output is ciphertext. A confirmed
`--reveal` writes a `cookie-export` event to the audit log (browser, domain
filter, count, format — no values) and prints a plaintext warning to stderr so
it cannot slip into a transcript unnoticed. `export` (portable store)
additionally requires `--confirm`.

### 4b. Every entry point is gated, not just the daemon

There are three ways an agent can reach cookie injection, and all three
evaluate the same policy and write the same audit trail:

- **Daemon** (`/v1/request`, `/v1/check`): bearer token (admin or scoped),
  `evaluate()` → `adminCanProxy` check → token cookie controls
  (`maxCookies` / `cookieNames`), with every redirect hop re-scoped.
- **CLI** (`send` / `check`): an agent that can run a shell could bypass the
  daemon, so the local path funnels through `gateLocalRequest` — identity
  from `--token-file` / `READ_COOKIES_TOKEN_FILE` (or anonymous-local, which is
  treated as the admin identity), the same `evaluate()` + `adminCanProxy` +
  cookie controls + rate/budget limits, and the same audit events
  (`tokenFp=local-cli` for anonymous callers). Without a policy file the
  historical local behaviour (allow, no token) is kept.
- **MCP stdio** (`cookies_proxy_request` / `cookies_check`): the process
  boundary is the authorization (there is no bearer token to present), so the
  caller holds the admin identity — which is why `adminCanProxy=false`
  (lockdown) must stop these tools too. It does, with an explainable error
  pointing at scoped tokens; read-only tools (`cookies_count`) stay usable, and
  `policy defaults` (`--max-cookies` / `--cookie-names`) constrain MCP injection
  as well.

An agent therefore cannot pick a weaker entry point: lockdown, deny rules,
token caps and audit coverage follow it to every surface.

### 5. Audit everything, store nothing — and prove it wasn't edited

Every cookie read is recorded — daemon or CLI, count or full extract, grant
or mere request: token requests (authorize_request, even when never
approved), grants/revocations/prunes, cookie_read (browser, domain filter,
counts), proxied requests (request/check — CLI direct calls are audited
identically and marked tokenFp=local-cli), localStorage key listings
(keys_read), counts, denials (policy_deny / rate_limited /
budget_exhausted / cookie_cap), exports and reveals. The audit stores no
cookie names or values and strips query strings by construction. The
optional DuckDB analytics copy (`audit sync` → `audit.duckdb` in the
workspace) mirrors the same sanitized fields only — the hash of each record
is the primary key, and the JSONL trail remains the tamper-evident source
of truth.

Every credential-touching operation appends a JSONL event (token fingerprint,
host, path, counts, redaction count, request id). The audit layer strips query
strings and never accepts names or values. The log rotates at 5 MiB.

Each record carries `prev` + `hash` (sha256 of the previous hash and the
canonical record): `audit verify` (and `status`, which embeds the verdict)
walks the chain and pinpoints modified, inserted or removed records. The chain
is *tamper-evident*, not tamper-proof — someone with write access can rewrite
the whole history consistently; what it catches is casual or partial edits.
Records written before v2 have no hash (`legacy` count) and are tolerated as
chain start points; logs written by pre-chain versions may legitimately verify
`ok:false` at the boundary — run `audit clear` to start a clean chain if you
don't need that history. Multiple processes append safely: every write seeds
from the on-disk chain tail, and a record whose `prev` is empty starts a new
legitimate segment (restart/rotation).

#### Signed anchor: proving the whole history, not just the middle

The hash chain catches in-place edits and holes, but a process with write access
can also truncate the log and recompute every hash from scratch — the result is
internally consistent and chain verification alone would call it clean.
`audit anchor sign` closes that gap: it pins the chain's first hash (head), the
hash at the signed position (tail) and the record count, and signs them with an
HMAC-SHA256 key kept in the workspace (`audit-anchor.key`, mode 0600, generated
on first use with 32 random bytes). The key is never printed — only a 12-hex
fingerprint of it (`anchorKeyFingerprint`), so the logs and the terminal can
show *which* key signed without exposing it.

- `audit anchor status` — signed? / `signedAt` / head / tail / count / key
  present? / key fingerprint / chain verdict / imported-witness verdict.
- `audit anchor sign` — sign the current tip; the signing event itself becomes
  the next audited record (`audit-anchor-sign`).
- `audit anchor export <file>` — write a **witness** (0600) holding only
  `version / exportedAt / head / tail / count`, **no audit records, no URLs, no
  cookie material**; keep it offline or on another host.
- `audit anchor compare <file>` — cross-check the local chain against a witness.
- `audit anchor import <file>` — store a witness in the workspace so every later
  `audit verify` re-checks it (exit 1 on any mismatch).

The signed prefix stays valid as the log grows: the anchor pins the hash at the
signed position, so legitimate appends do not invalidate it until it is
re-signed. `audit verify` now returns a combined verdict — `ok` is
`chain.ok && anchor.ok`, with both halves reported — so an anchor mismatch
cannot be masked by a clean chain. The status values are specific about *what*
went wrong:

| status | meaning |
| --- | --- |
| `ok` / `unsigned` | chain matches the anchor / no anchor signed yet (`unsigned` is not a failure) |
| `count-short` | anchor signed N records but the log holds fewer — history was deleted after signing |
| `head-mismatch` | the chain was rewritten from the beginning |
| `tail-mismatch` | records up to the signed tail were rewritten |
| `sig-mismatch` | anchor edited, or signed by a different (replaced) key |
| `key-missing` / `key-replaced` | the key is absent / present but malformed — restore it from a backup |
| `anchor-corrupt` | anchor file unreadable (truncated or modified) |
| witness: `count-mismatch` / `head-mismatch` / `tail-mismatch` / `witness-corrupt` | imported witness disagrees with the local chain / witness file is malformed |

Honest bound: the HMAC key lives next to the log. An attacker who rewrites the
log *and* holds the key can re-sign the rewritten history. The anchor raises the
bar from "edit the file" to "edit the file and steal a 0600 key", and the
external witness removes the key requirement entirely — a witness kept off-host
proves the count/head/tail even when the local key is lost or replaced. The
anchor does not protect against a host that is fully compromised at the moment
of signing.

### 6. Local isolation

The daemon binds 127.0.0.1 only — as a hard invariant, not a default: any
non-loopback `host` (0.0.0.0, a LAN IP, `::`) is rejected at startup, and the
actually-bound address is re-verified after listen. There is no configuration
path that exposes cookie injection beyond this machine.

**First-use authorization with TTL.** A new agent starts with zero
capabilities: its first call fails (401/403), and `authorize request <agent>`
merely registers a pending note. The user's approval —
`authorize approve <agent> --days 7|30 [...]` — is the single act that mints
a credential, and it is a CONFIRMED act: the command first prints exactly
what will be granted (agent, domains, validity, caps, the request id) and
requires typing `yes`; non-interactive sessions must pass `--yes` explicitly
so an agent can never silently approve itself. `--code` binds the approval
to the pending request's id, so a stale or spoofed request cannot be
approved by mistake. the plaintext goes to a 0600 per-agent file
(`~/.read-cookies/agents/<agent>.token`), never through the chat transcript.
Inside the validity window no re-authorization happens; once expired the
daemon denies and the flow repeats. Re-approval replaces the credential
(old plaintext invalidated); `authorize revoke` cuts an agent off instantly.
Every grant/revoke is audited.

Beyond loopback, every caller still needs a bearer token (admin token in a
0600 file, plus optional policy-scoped tokens), and domain policy can deny or
restrict callers per-domain. Chromium decryption requires a macOS keychain
consent click; Safari requires Full Disk Access — both are user-visible
consent gates, not silent paths.

Scoped tokens can additionally be constrained at issue time —
`policy token add <name> --domains <list> [--expires-in 30d] [--max-requests N]
[--rate-limit 30] [--max-cookies K] [--cookie-names a,b]`:
- **expiry** — denied after the timestamp (policy evaluation);
- **request budget** — total authorized requests, persisted in `usage.json`,
  enforced server-side (`403 budget_exhausted` when gone);
- **rate limit** — sliding-window requests/minute, in-process (`429`);
- **cookie cap** — at most K cookies injected into ONE request; exceeding it
  is a `403 cookie_cap` denial, never a silent truncate (a truncated
  injection changes what the target sees without telling the agent why);
- **cookie name allowlist** — only the listed cookie names may be injected at
  all; everything else is filtered out of the candidate set before the cap;
- **policy defaults** — `policy defaults set --max-cookies K [--cookie-names]`
  stores fallbacks inherited by any token without explicit values;
- **rotation** — `policy token rotate <name>` issues a new plaintext and
  revokes the old hash immediately, keeping scope and limits.

**Default-closed agent posture.** `policy lockdown` (or the primitives
`policy set-default deny` + `policy admin-proxy off`) flips the daemon to
"agents only get explicitly minted scoped tokens": the policy default denies,
and the admin token becomes management-only (`adminCanProxy=false` — it can
still read policy/audit/metrics/counts, but `/v1/request` and `/v1/check`
return 403). `adminCanProxy=false` is enforced on every injection entry point,
not just the daemon: the local CLI (`send`/`check`) and the MCP stdio server
(`cookies_proxy_request`/`cookies_check`) refuse the same way and explain that
a scoped token is required. Read-only surfaces (`cookies_count`, policy/audit
reads) stay available; `policy defaults` (`--max-cookies` / `--cookie-names`)
apply to MCP injection too. Handing an agent the admin token then grants it nothing to
inject with; a leaked scoped token is fenced by domain, path, expiry,
budget, rate, name allowlist and cookie cap, and every one of those denials
is audited with the token fingerprint.
The policy and usage files are written atomically (tmp + rename) so a crash
never leaves half an authorization state. The daemon also caps concurrent
proxied requests (default 8, `503` beyond) and shuts down gracefully on
SIGTERM/SIGINT with a final audit event.

## Out of scope (honest limits)

- **Same-user processes.** The agent itself runs with the user's privileges and
  could read the cookie databases, the keychain (with consent), or this tool's
  token file directly. This tool raises the cost of *casual or injected*
  exfiltration and makes it auditable; it cannot constrain software that
  already has the user's full authority. Sandboxing the agent is a separate,
  complementary measure.
- **The target site always sees its own cookies.** That is what "reuse the
  login session" means. Scrubbing keeps values out of the *agent's* context;
  it cannot unsend a request. Scope where values travel with domain policy
  (`policy` subcommand) before pointing the tool anywhere new.
- **Non-exact / short-value reflection.** Sites that transform values (hash,
  truncate, split) before echoing them defeat substring matching; values under
  8 bytes are not scrubbed from free text at all.
- **`saveTo --no-scrub`** writes the raw response to disk by explicit choice; the opt-out is audited (`scrub=off`) and reported as `saved: "raw (scrub disabled)"`. Exact-substring limits above apply to the scrubbed path.
- The audit hash chain is tamper-evident, not tamper-proof, and the HMAC anchor
  shares the workspace with the log: whoever holds the 0600 key can rebuild and
  re-sign the history. Keep the witness file (and, for high-assurance setups, the
  key) off this host — see invariant 5, "Signed anchor".
- `policy scrub-required` is only as strong as the policy file itself: an
  operator who can edit the policy can turn it off. Its value is that the
  refusal happens at *every* entry point with one audited sentence, so an
  agent cannot downgrade on its own.
- `/v1/metrics` (admin token only) exposes operational counters and latency
  percentiles only — no hosts, URLs, token names or values by construction.
- Encrypted portable exports are protected by the passphrase (AES-256-GCM +
  scrypt); a weak passphrase is a weak export.

## Verifying this document

`npm test` in `read-cookies/` includes dedicated suites: `test/redact.test.ts`
(body/header/redirect/URL scrubbing, base64 alignments, short-value cutoff,
byte-faithful opt-out), `test/platform15.test.ts` (localStorage values masked
by default; `keys --reveal` refused without confirmation, revealed after the
user types "yes" in a real PTY), `test/platform17.test.ts` (plaintext confirmation gate
for `cookies --reveal` / `keys --reveal` / plaintext export — including a real
PTY run), `test/platform18.test.ts` (saveTo/`--output` scrubbed on disk,
`--no-scrub` byte-faithful and audited), `test/platform19.test.ts` (MCP honours
`adminCanProxy` and policy cookie defaults, over dispatch and stdio),
`test/platform20.test.ts` (org-level `policy scrub-required`: daemon / CLI / MCP
all refuse `scrubSecrets:false` with the same sentence + `policy_deny` audit,
and the default posture keeps the audited opt-out), `test/platform21.test.ts`
(anchor + witness: verify fails after the whole chain is rebuilt, a witness is
head/tail/count only at mode 0600, compare/import decide consistency, a
missing or replaced anchor key fails instead of passing), and
`test/platform2.test.ts` (audit chain tamper detection + legacy tolerance +
query filters, token expiry/rotation/validation, usage budgets, CRLF header
rejection, downgrade detection, charset decoding, JWT pattern scrubbing,
rate-limit/429, budget/403, concurrency/503). Run `npm run typecheck && npm test`
— both green is the minimum bar for any change touching the request path.
