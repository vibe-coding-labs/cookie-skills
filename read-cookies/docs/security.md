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
scoping). Arbitrary binary downloaded via `saveTo` is written to a local file
without scanning (it is not shown to the agent by the tool; the agent could
read the file itself only by leaving the tool — see out-of-scope).

### 3. No endpoint returns credential material

`/v1/request`, `/v1/check`, `/v1/cookies/count`, `list`, `keys`, `check`:
none of them return cookie names or values. `keys` lists localStorage key
**names** only. `check` redacts response bodies (login endpoints often echo
fresh tokens) and returns a tri-state verdict.

### 4. Explicit export is masked by default and audited when not

The `cookies` command masks every value as `redacted(len=N)` unless the user
passes `--reveal` on the command line. A `--reveal` run writes a `cookie-export`
event to the audit log (browser, domain filter, count, format — no values) and
prints a plaintext warning to stderr so it cannot slip into a transcript
unnoticed. `export` (portable store) additionally requires `--confirm`.

### 5. Audit everything, store nothing

Every credential-touching operation appends a JSONL event (token fingerprint,
host, path, counts, redaction count). The audit layer strips query strings and
never accepts names or values. The log rotates at 5 MiB.

### 6. Local isolation

The daemon binds 127.0.0.1 only, requires a bearer token (admin token in a
0600 file, plus optional policy-scoped tokens), and domain policy can deny or
restrict callers per-domain. Chromium decryption requires a macOS keychain
consent click; Safari requires Full Disk Access — both are user-visible
consent gates, not silent paths.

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
- **`saveTo` files** bypass body scrubbing (bytes never enter the response).
- Encrypted portable exports are protected by the passphrase (AES-256-GCM +
  scrypt); a weak passphrase is a weak export.

## Verifying this document

`npm test` in `read-cookies/` includes a dedicated suite (`test/redact.test.ts`)
covering: body/header/redirect/URL scrubbing of reflected cookie values,
credential (bearer) scrubbing, base64 alignment handling, the short-value
cutoff, and the no-op case. Run `npm run typecheck && npm test` — both green is
the minimum bar for any change touching the request path.
