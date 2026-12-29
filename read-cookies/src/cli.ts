/**
 * read-cookies CLI — lets an AI agent use cookies stored by the browsers on
 * this macOS machine. Zero runtime dependencies: run with
 * `node src/cli.ts <command> [options]` (Node >= 22.18).
 *
 * Commands:
 *   list                      detect browsers/profiles and count cookies
 *   cookies [options]         extract cookie values (prints them — prefer send/serve)
 *   send [options]            proxy one HTTP request with cookies injected
 *                             server-side; prints only the response
 *   serve [options]           start the local HTTP daemon (127.0.0.1) exposing
 *                             /v1/request for any language on this machine
 */
import type { BrowserReport, CookieEntry, CookieGroup, ExtractOptions } from "./types.ts";
import { BROWSERS, findBrowser, chromiumCookieDbPaths } from "./browsers.ts";
import { countChromiumCookies, extractChromiumCookies, countChromiumCookiesMatching } from "./chromium.ts";
import { firefoxProfileDbPaths, countFirefoxCookies, extractFirefoxCookies } from "./firefox.ts";
import { safariCookiePath, countSafariCookies, extractSafariCookies } from "./safari.ts";
import { executeProxiedRequest, browserCookieGatherer, type ProxyRequestSpec, type ProxyResponse } from "./httpproxy.ts";
import { startServer, countCookies, DEFAULT_PORT, defaultTokenFile } from "./server.ts";
import { loadPolicy, savePolicy, createScopedToken, rotateScopedToken, removeScopedToken, validatePolicy, parseDuration, matchPathPattern, tokenFingerprint } from "./policy.ts";
import { toCsv } from "./csv.ts";
import { buildReport, renderMarkdown, renderHtml } from "./report.ts";
import { captureSnapshot, loadSnapshots, saveSnapshot, getSnapshot, diffSnapshots, summarizeDiff, defaultSnapshotsFile } from "./snapshot.ts";
import { explainPolicy } from "./policyexplain.ts";
import { requestAuthorization, approveAuthorization, authorizationStatus, listAuthorizations, revokeAuthorization, previewApproval, renderGrantSummary, pruneExpired } from "./authorize.ts";
import { createInterface } from "node:readline/promises";
import { storeEntriesAsCookieEntries } from "./portablestore.ts";
import { AuditLog, auditRequest } from "./audit.ts";
import { evaluateCheck } from "./sessioncheck.ts";
import { scanLocalStorage } from "./localstorage.ts";
import { maskKeyValues } from "./keysview.ts";
import { gateLocalRequest, LocalGateDenied, type LocalGate } from "./localgate.ts";
import { confirmPlaintext, ConfirmationRequired } from "./confirm.ts";
import { CookieCapError, SCRUB_REQUIRED_MESSAGE, scrubOptOutDenied } from "./policy.ts";
import { importEntries, loadStore, saveStore, getStoreKey, listStores, storeFilePath, rotateStoreKey, defaultStoreFile, encryptWithPassphrase, decryptWithPassphrase, type StoreEntry, type EncryptedFile } from "./portablestore.ts";
import { loadConfig, saveConfig, addJob, removeJob, startScheduler, loadHistory, type KeepaliveAlertConfig } from "./keepalive.ts";
import { installService, uninstallService } from "./launchd.ts";
import { startMcpServer } from "./mcp.ts";
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { workspaceLayout, workspaceRoot, ensureWorkspace, storageStatus } from "./workspace.ts";
import { isDuckDbAvailable, DuckAuditStore } from "./auditstore.ts";
import { verifyWorkspace, backupWorkspace, listBackups, restoreBackup } from "./storage.ts";
import { anchorStatus, compareWitness, exportWitness, importWitness, readWitnessFile, signAnchor, verifyAnchor } from "./auditAnchor.ts";

interface CliArgs {
  command: string;
  browser: string;
  domains: string[];
  names: string[];
  profiles: string[];
  format: "json" | "header" | "netscape" | "text";
  includeExpired: boolean;
  redact: boolean;
  reveal: boolean;
  limit: number;
  countOnly: boolean;
  help: boolean;
  url: string;
  method: string;
  data: string | null;
  dataBinary: string | null;
  jsonFlag: boolean;
  params: [string, string][];
  headers: string[];
  follow: boolean;
  maxRedirects: number;
  timeoutSec: number;
  output: string | null;
  scrub: boolean;
  retries: number;
  port: number;
  tokenFile: string;
  /** --token-file given on the command line (vs. the built-in default) */
  tokenFileExplicit: boolean;
  rotateToken: boolean;
  expectStatus: number | null;
  indicators: string[];
  notIndicators: string[];
  authKey: string | null;
  authOrigin: string | null;
  authBrowser: string | null;
  domainsScope: string[];
  tokenName: string | null;
  out2: string | null;
  snapshotsFile: string | null;
  snapshotDomain: string | null;
  asAdmin: boolean;
  inFile: string | null;
  passphrase: string | null;
  jobName: string | null;
  intervalMinutes: number;
  confirm: boolean;
  servicePort: number;
  jobUrl: string | null;
  jobBrowser: string;
  expiresIn: string | null;
  maxRequests: number | null;
  maxCookies: number | null;
  cookieNames: string[];
  days: number | null;
  keep: number | null;
  code: string | null;
  force: boolean;
  rateLimitPerMin: number | null;
  auditEvent: string | null;
  auditHost: string | null;
  auditTokenName: string | null;
  since: string | null;
  until: string | null;
  auditMethod: string | null;
  status: string | null;
  redactionsMin: number | null;
  detail: string | null;
  groupBy: string | null;
  exportFile: string | null;
  version: boolean;
  mergeMode: "skip" | "replace";
  store: string | null;
  stores: string[];
  paths: string[];
}

const USAGE = `read-cookies — use cookies stored by local browsers on this Mac (for AI agents)

Usage:
  node src/cli.ts list [options]
  node src/cli.ts cookies [options]
  node src/cli.ts send --url <url> [options]
  node src/cli.ts serve [options]

Commands:
  list      detect installed browsers, profiles and cookie counts
  cookies   inspect cookies (values masked by default; --reveal prints them)
  send      perform an HTTP request with matching cookies injected here;
            only the response is printed — cookie values never reach you
  serve     run the local cookie-proxy daemon (127.0.0.1) with a JSON API;
            pair with the SDK clients in sdk/ and docs/api.md
  check     is the login session still usable? tri-state result, no secrets
  status    show daemon/policy/store/keepalive state
  stop      stop a running daemon
  policy    domain allow/deny + scoped API tokens (policy show/token add/explain ...)
  authorize first-time agent authorization: the AGENT runs "authorize request",
            the USER runs "authorize approve <agent> --days 7|30" which mints a
            credential that expires; after expiry the flow repeats
  snapshot  save|list|show|diff cookie-session snapshots (values hashed, never stored)
  audit     show|query|stats|report|verify|sync|clear the audit log
            (tamper-evident hash chain; sync mirrors it into the workspace
            DuckDB database for analytical queries)
  storage   workspace storage ops: status (layout + sizes + DuckDB state),
            verify (audit chain, JSON integrity, permissions), backup
            [--keep n] (retains newest n), backups (list), restore <name>
            --confirm
  keys      list localStorage credential key names for an origin (no values)
  export    write cookies to a portable file (--passphrase to encrypt)
  import    import a portable export into the encrypted local store
  keepalive add|remove|list periodic session keep-alive jobs
  install-service / uninstall-service
            run the daemon via macOS LaunchAgent (login autostart)
  mcp       run as an MCP (Model Context Protocol) stdio server

Options (cookies/list):
  --browser <key|all>    browser to read: chrome, edge, brave, arc, opera, vivaldi,
                         chromium, firefox, safari, ... or "all" (default: all)
  --domain <host>        match cookie host by suffix (repeatable)
  --name <name>          exact cookie name match (repeatable)
  --profile <name>       profile directory filter (repeatable)
  --format <type>        cookies: json (default) | header | netscape;  send: json (default) | text
  --expired              include expired cookies
  --redact               mask values as redacted(len=N) — already the default;
                         only --reveal (user-confirmed) prints plaintext
  --reveal               print real cookie values — ONLY when the user explicitly
                         asked for them; needs the user's confirmation (typed
                         "yes" in a TTY, --yes in scripts); every reveal is
                         written to the audit log
  --limit <n>            max cookies per profile, newest first (default: 1000)
  --count                counts only; never decrypts, never touches the Keychain

Options (send):
  --url <url>            target URL (required)
  --method <verb>        GET (default) | POST | PUT | PATCH | DELETE | HEAD
  --data <body|@file>    request body as text (@file reads a UTF-8 file)
  --data-binary <@file>  request body from file, sent byte-for-byte (binary safe)
  --json <text>          request body with content-type: application/json
  --param <"k=v">        query parameter, URL-encoded (repeatable)
  --header <"K: V">      extra request header (repeatable)
  --follow               follow redirects, re-injecting cookies per hop
  --max-redirects <n>    default 5
  --timeout <seconds>    default 30
  --output <file>        save the response body to a file instead of stdout
                         (scrubbed like stdout; raw bytes need --no-scrub)
  --no-scrub             return the byte-faithful response: skip the default
                         scrubbing of injected credentials echoed back by the
                         target (the opt-out is written to the audit log)
  --retries <n>          retry network-level failures for GET/HEAD/OPTIONS
                         (default 0; HTTP error statuses are never retried)

Options (serve):
  --port <n>             listen port (default: ${DEFAULT_PORT})
  --token-file <path>    bearer token file (default: ${defaultTokenFile()})
  --rotate-token         generate a fresh token on start
  --store <name>         (serve: repeatable) merge a named portable store into
                         the injection pool alongside the default store
  (re-running serve while a daemon is up reports it instead of double-binding)

Options (check):
  --url <url>            endpoint to probe (required)
  --expect-status <n>    expected HTTP status (default 200)
  --indicator <text>     substring required in the body (repeatable)
  --not-indicator <txt>  substring that must be absent (repeatable)

Options (keys):
  --auth-origin <origin> origin to scan, e.g. https://example.com (required)
  --browser <key>        Chromium-family browser (default: chrome)
  Lists localStorage key NAMES plus a length fingerprint — never values. Values
  are injected server-side via send --auth-key <key> [--auth-origin <origin>].
  --reveal prints the values; it needs the user's confirmation (TTY prompt,
  or --yes in scripts) and writes a keys_read audit entry.

Options (export/import):
  --domains <a,b>        scope (export)
  --passphrase <p>       encrypt the portable export (AES-256-GCM + scrypt)
  --output <file>        export/import file (default: read-cookies-export.json)
  --merge <mode>         import conflict policy: skip (default — existing wins)
                         | replace (imported wins)
  --store <name>         operate on a named store (store.<name>.json); the
                         default store is the daemon's injection source
  export requires --confirm (it moves credentials)

Options (authorize):
  authorize request <agent> [--domains a,b]
        agent-side: register a pending request (no secrets); reports "valid"
        and exits 0 while a credential is inside its window
  authorize approve <agent> --days <n> [--code <id>] [--domains a,b]
        [--max-cookies k] [--cookie-names a,b]
        user-side: THE authorization act. Shows exactly what will be granted
        and asks for typed confirmation (yes) — pass --yes to skip the prompt
        in scripts. --code must match the id the agent's request printed.
        Mints a scoped token that expires after n days and writes it to
        ~/.read-cookies/agents/<agent>.token (0600); re-approval after (or
        before) expiry replaces the credential
  authorize status [<agent>] | revoke <agent> | prune
        prune removes expired credentials from the policy (housekeeping)

Options (policy):
  policy show
  policy set-default <allow|deny>
  policy allow|deny|remove <domain>
  policy validate
  policy route add <pattern> <allow|deny> --paths "/api/*,/"
  policy route list | policy route remove <pattern>
  policy token add <name> --domains a.com,b.com [--paths "/api/*"] [--expires-in 30d]
        [--max-requests 1000] [--rate-limit 30] [--max-cookies 5] [--cookie-names a,b]
        (prints the token once; --max-cookies caps cookies injected per request,
         --cookie-names restricts WHICH cookie names may be injected at all)
  policy token list | policy token rotate <name> | policy token remove <name>
  policy defaults set --max-cookies <n> [--cookie-names a,b] | show | clear
        policy-wide fallbacks inherited by tokens without explicit values
  policy admin-proxy on|off
        when off, the admin token cannot drive /v1/request|/v1/check — it is
        management-only; agents must hold an explicitly minted scoped token
  policy scrub-required on|off
        when on, scrubSecrets:false / --no-scrub is refused at every entry
        point (daemon, CLI send, MCP) — responses must be scrubbed; default
        off (the opt-out stays available and audited as scrub=off)
  policy lockdown
        default=deny + admin-proxy off in one step (the "agents only get
        explicit scoped tokens" posture); revert: set-default allow + admin-proxy on

Options (audit / keepalive / services):
  audit show [--limit <n>] [--event <name>] [--audit-host <host>]
        [--token-name <name>] [--since <ISO | 24h>]
  audit verify        walk the tamper-evidence hash chain AND check it against
                      the signed anchor; exit 1 on tampering or anchor mismatch
  audit anchor status | sign | export <file> | compare <file> | import <file>
                      sign the chain tip with an HMAC key kept in the workspace
                      (0600, only its fingerprint is printed); export a witness
                      (chain head/tail/count, no audit records) for offline
                      comparison, import one to cross-check on every verify
  audit clear
  keepalive add --url <u> --name <n> --interval <min> [--indicator <text>]
  keepalive list | history [--job <n>] | keepalive remove --name <name>
  keepalive alert url <webhook> | command <argv> | every <n> | clear
  install-service --service-port <n> | uninstall-service

Options (store):
  store list                        all stores with entry counts
  store rotate-key [--store <name>] re-encrypt the store under a fresh 32-byte
                                    key (Keychain first, 0600 file fallback);
                                    refuses when READ_COOKIES_STORE_KEY is set

Other:
  --version           print the read-cookies version

Notes:
  * send/serve are the recommended interface: cookies stay inside this tool.
  * send/check obey the same policy as the daemon: once a policy file exists,
    deny/route/default rules apply to every injection — pass --token-file (or
    READ_COOKIES_TOKEN_FILE) to act as a scoped token; policy.adminCanProxy=false
    refuses the anonymous local caller. No policy file = historical allow-all.
  * Chromium browsers keep their cookie key in the macOS Keychain: the first
    decryption run pops a consent dialog — the user must click "Always Allow".
    Use --count or the /v1/cookies/count endpoint to avoid triggering it.
  * Safari requires Full Disk Access for the host terminal app.

Examples:
  node src/cli.ts list
  node src/cli.ts cookies --browser chrome --domain github.com --count
  node src/cli.ts send --url https://api.github.com/user --header "Accept: application/vnd.api+json"
  node src/cli.ts send --url https://example.com/api -X POST --data '{"a":1}' --follow
  node src/cli.ts serve &      # then see docs/api.md for the HTTP API + SDKs
`;

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    command: "",
    browser: "all",
    domains: [],
    names: [],
    profiles: [],
    format: "json",
    includeExpired: false,
    redact: false,
    reveal: false,
    limit: 1000,
    countOnly: false,
    help: false,
    url: "",
    method: "GET",
    data: null,
    dataBinary: null,
    jsonFlag: false,
    params: [],
    headers: [],
    expectStatus: null,
    indicators: [],
    notIndicators: [],
    authKey: null,
    authOrigin: null,
    authBrowser: null,
    domainsScope: [],
    tokenName: null,
    out2: null,
    snapshotsFile: null,
    snapshotDomain: null,
    asAdmin: false,
    inFile: null,
    passphrase: null,
    jobName: null,
    intervalMinutes: 30,
    confirm: false,
    servicePort: DEFAULT_PORT,
    jobUrl: null,
    jobBrowser: "all",
    expiresIn: null,
    maxRequests: null,
    maxCookies: null,
    cookieNames: [],
    days: null,
    keep: null,
    code: null,
    force: false,
    rateLimitPerMin: null,
    auditEvent: null,
    auditHost: null,
    auditTokenName: null,
    since: null,
    until: null,
    auditMethod: null,
    status: null,
    redactionsMin: null,
    detail: null,
    groupBy: null,
    exportFile: null,
    version: false,
    mergeMode: "skip",
    store: null,
    stores: [],
    paths: [],
    follow: false,
  maxRedirects: 5,
  timeoutSec: 30,
  output: null,
  scrub: true,
  retries: 0,
  port: DEFAULT_PORT,
  tokenFile: defaultTokenFile(),
  tokenFileExplicit: false,
  rotateToken: false,
  };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const next = (): string => {
      const v = argv[++i];
      if (v === undefined) {
        throw new UsageError(`missing value for ${arg}`);
      }
      return v;
    };
    switch (arg) {
      case "--browser":
        args.browser = next();
        break;
      case "--domain":
        args.domains.push(next());
        break;
      case "--name":
        args.names.push(next());
        break;
      case "--profile":
        args.profiles.push(next());
        break;
      case "--format": {
        const fmt = next();
        if (fmt !== "json" && fmt !== "header" && fmt !== "netscape" && fmt !== "text") {
          throw new UsageError(`unknown --format "${fmt}" (expected json|header|netscape|text)`);
        }
        args.format = fmt;
        break;
      }
      case "--expired":
        args.includeExpired = true;
        break;
      case "--redact":
        args.redact = true;
        break;
      case "--reveal":
        args.reveal = true;
        break;
      case "--no-scrub":
        args.scrub = false;
        break;
      case "--retries": {
        const n = Number(next());
        if (!Number.isInteger(n) || n < 0 || n > 5) throw new UsageError("--retries expects an integer 0..5");
        args.retries = n;
        break;
      }
      case "--expires-in":
        args.expiresIn = next();
        break;
      case "--max-requests": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) throw new UsageError("--max-requests expects a positive integer");
        args.maxRequests = n;
        break;
      }
      case "--rate-limit": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) throw new UsageError("--rate-limit expects a positive integer (requests per minute)");
        args.rateLimitPerMin = n;
        break;
      }
      case "--max-cookies": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) throw new UsageError("--max-cookies expects a positive integer (cookies injected per request)");
        args.maxCookies = n;
        break;
      }
      case "--cookie-names":
        for (const cn of next().split(",")) {
          const trimmed = cn.trim();
          if (trimmed !== "") args.cookieNames.push(trimmed);
        }
        break;
      case "--days": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) throw new UsageError("--days expects a positive integer (credential validity in days, e.g. 7 or 30)");
        args.days = n;
        break;
      }
      case "--force":
      case "--yes":
        args.force = true;
        break;
      case "--code":
        args.code = next();
        break;
      case "--keep": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) throw new UsageError("--keep expects a positive integer (backups retained)");
        args.keep = n;
        break;
      }
      case "--event":
        args.auditEvent = next();
        break;
      case "--audit-host":
        args.auditHost = next();
        break;
      case "--token-name":
        args.auditTokenName = next();
        break;
      case "--since":
        args.since = next();
        break;
      case "--until":
        args.until = next();
        break;
      case "--method":
        args.auditMethod = next();
        break;
      case "--status":
        args.status = next();
        break;
      case "--redactions-min": {
        const n = Number(next());
        if (!Number.isInteger(n) || n < 0) throw new UsageError("--redactions-min expects a non-negative integer");
        args.redactionsMin = n;
        break;
      }
      case "--detail":
        args.detail = next();
        break;
      case "--group-by": {
        const v = next();
        if (!["event", "host", "tokenName", "method", "status"].includes(v)) {
          throw new UsageError("--group-by expects event|host|tokenName|method|status");
        }
        args.groupBy = v;
        break;
      }
      case "--by": {
        const v = next();
        if (!["event", "host", "tokenName", "method", "status"].includes(v)) {
          throw new UsageError("--by expects event|host|tokenName|method|status");
        }
        args.groupBy = v;
        break;
      }
      case "--snapshots":
        args.snapshotsFile = next();
        break;
      case "--snapshot-domain":
        args.snapshotDomain = next();
        break;
      case "--as-admin":
        args.asAdmin = true;
        break;
      case "--export":
        args.exportFile = next();
        break;
      case "--until":
        args.until = next();
        break;
      case "--method":
        args.auditMethod = next();
        break;
      case "--status":
        args.status = next();
        break;
      case "--redactions-min": {
        const n = Number(next());
        if (!Number.isInteger(n) || n < 0) throw new UsageError("--redactions-min expects a non-negative integer");
        args.redactionsMin = n;
        break;
      }
      case "--detail":
        args.detail = next();
        break;
      case "--group-by": {
        const v = next();
        if (!["event", "host", "tokenName", "method", "status"].includes(v)) {
          throw new UsageError("--group-by expects event|host|tokenName|method|status");
        }
        args.groupBy = v;
        break;
      }
      case "--by": {
        const v = next();
        if (!["event", "host", "tokenName", "method", "status"].includes(v)) {
          throw new UsageError("--by expects event|host|tokenName|method|status");
        }
        args.groupBy = v;
        break;
      }
      case "--snapshots":
        args.snapshotsFile = next();
        break;
      case "--snapshot-domain":
        args.snapshotDomain = next();
        break;
      case "--as-admin":
        args.asAdmin = true;
        break;
      case "--export":
        args.exportFile = next();
        break;
      case "--version":
      case "-v":
        args.version = true;
        break;
      case "--merge": {
        const v = next();
        if (v !== "skip" && v !== "replace") throw new UsageError("--merge expects skip|replace (default skip)");
        args.mergeMode = v;
        break;
      }
      case "--paths":
        for (const p of next().split(",")) {
          const trimmed = p.trim();
          if (trimmed !== "") args.paths.push(trimmed);
        }
        break;
      case "--store": {
        const name = next();
        args.store = name; // import/export: the single named store
        args.stores.push(name); // serve: repeatable extra injection sources
        break;
      }
      case "--limit": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) {
          throw new UsageError("--limit expects a positive integer");
        }
        args.limit = n;
        break;
      }
      case "--count":
        args.countOnly = true;
        break;
      case "--url":
      case "-u":
        args.url = next();
        break;
      case "--method":
      case "-X":
        args.method = next();
        break;
      case "--data":
      case "-d":
        args.data = next();
        break;
      case "--data-binary":
        args.dataBinary = next();
        break;
      case "--json":
        args.jsonFlag = true;
        args.data = next();
        break;
      case "--param":
        {
          const raw = next();
          const eq = raw.indexOf("=");
          if (eq <= 0) {
            throw new UsageError(`--param expects "name=value", got "${raw}"`);
          }
          args.params.push([raw.slice(0, eq).trim(), raw.slice(eq + 1)]);
        }
        break;
      case "--header":
      case "-H":
        args.headers.push(next());
        break;
      case "--follow":
      case "-L":
        args.follow = true;
        break;
      case "--max-redirects": {
        const n = Number(next());
        if (!Number.isInteger(n) || n < 0) {
          throw new UsageError("--max-redirects expects a non-negative integer");
        }
        args.maxRedirects = n;
        break;
      }
      case "--timeout": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) {
          throw new UsageError("--timeout expects a positive integer (seconds)");
        }
        args.timeoutSec = n;
        break;
      }
      case "--output":
      case "-o":
        args.output = next();
        break;
      case "--in":
        args.inFile = next();
        break;
      case "--port": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0 || n > 65535) {
          throw new UsageError("--port expects an integer in 1..65535");
        }
        args.port = n;
        break;
      }
      case "--token-file":
        args.tokenFile = next();
        args.tokenFileExplicit = true;
        break;
      case "--rotate-token":
        args.rotateToken = true;
        break;
      case "--expect-status": {
        const n = Number(next());
        if (!Number.isInteger(n) || n < 100 || n > 599) throw new UsageError("--expect-status expects 100..599");
        args.expectStatus = n;
        break;
      }
      case "--indicator":
        args.indicators.push(next());
        break;
      case "--not-indicator":
        args.notIndicators.push(next());
        break;
      case "--auth-key":
        args.authKey = next();
        break;
      case "--auth-origin":
        args.authOrigin = next();
        break;
      case "--auth-browser":
        args.authBrowser = next();
        break;
      case "--domains":
        for (const d of next().split(",")) {
          const t = d.trim();
          if (t !== "") args.domainsScope.push(t);
        }
        break;
      case "--token-name":
        args.tokenName = next();
        break;
      case "--passphrase":
        args.passphrase = next();
        break;
      case "--confirm":
        args.confirm = true;
        break;
      case "--job":
        args.jobName = next();
        break;
      case "--interval": {
        const n = Number(next());
        if (!Number.isInteger(n) || n < 5) throw new UsageError("--interval expects minutes >= 5");
        args.intervalMinutes = n;
        break;
      }
      case "--service-port":
      case "--service-port-int": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0 || n > 65535) throw new UsageError("--service-port expects 1..65535");
        args.servicePort = n;
        break;
      }
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        if (arg.startsWith("--")) {
          throw new UsageError(`unknown option "${arg}"`);
        }
        positional.push(arg);
    }
  }
  if (args.help || args.version) return args;
  if (args.command === "") {
    if (positional.length === 0) {
      throw new UsageError("missing command (run with --help for the list)");
    }
    const cmd = positional[0] ?? "";
    const KNOWN = ["list", "cookies", "send", "serve", "check", "status", "stop", "store", "snapshot", "authorize", "storage",
      "policy", "audit", "keys", "export", "import", "keepalive", "install-service", "uninstall-service", "mcp"];
    if (!KNOWN.includes(cmd)) {
      throw new UsageError(`unknown command "${cmd}" (expected: ${KNOWN.join(" | ")})`);
    }
    args.command = cmd;
  }
  return args;
}

class UsageError extends Error {}
/** The user declined a plaintext disclosure at the prompt; nothing leaked. */
class AbortedDisclosure extends Error {}

/** Org posture: when the policy says responses must be scrubbed, the
 * `--no-scrub` opt-out is refused instead of merely audited. The shared
 * sentence lives in policy.ts so CLI, daemon and MCP say the same thing;
 * the refusal is audited here exactly like the daemon's 403. */
function enforceScrubPolicy(gate: LocalGate, url: string, scrubSecrets: boolean | undefined, audit: AuditLog): void {
  if (!scrubOptOutDenied(gate.policy, scrubSecrets)) return;
  audit.write({
    event: "policy_deny",
    tokenFp: gate.tokenFp,
    tokenName: gate.tokenName,
    url,
    detail: "scrubRequired=true: response scrubbing is mandatory (scrub=off refused)",
  });
  throw new UsageError(SCRUB_REQUIRED_MESSAGE);
}

function extractOptionsFor(args: CliArgs): ExtractOptions {
  return {
    domains: args.domains,
    names: args.names,
    profiles: args.profiles,
    includeExpired: args.includeExpired,
    limit: args.limit,
    redact: args.redact,
  };
}

function redactValues(cookies: CookieEntry[], redact: boolean): CookieEntry[] {
  if (!redact) return cookies;
  return cookies.map((c) => ({ ...c, value: c.value === "" ? "" : `redacted(len=${Buffer.byteLength(c.value, "utf8")})` }));
}

async function runList(args: CliArgs): Promise<BrowserReport[]> {
  const selected = selectBrowsers(args.browser);
  const reports: BrowserReport[] = [];
  for (const b of selected) {
    const report: BrowserReport = {
      key: b.key,
      name: b.name,
      kind: b.kind,
      userDataDir: b.userDataDir,
      keychainAccount: b.keychainAccount,
      detected: false,
      profiles: [],
      errors: [],
    };
    if (b.kind === "chromium") {
      for (const { profile, dbPath } of chromiumCookieDbPaths(b.userDataDir)) {
        report.detected = true;
        report.profiles.push({ name: profile, cookiePath: dbPath, cookieCount: countChromiumCookies(dbPath) });
      }
    } else if (b.kind === "firefox") {
      for (const { profile, dbPath } of firefoxProfileDbPaths(b.userDataDir)) {
        report.detected = true;
        report.profiles.push({ name: profile, cookiePath: dbPath, cookieCount: countFirefoxCookies(dbPath) });
      }
    } else {
      const path = safariCookiePath();
      if (path !== null) {
        report.detected = true;
        const { count, error } = countSafariCookies();
        report.profiles.push({ name: "default", cookiePath: path, cookieCount: count });
        if (error !== undefined) {
          report.errors.push(error);
        }
      }
    }
    reports.push(report);
  }
  return reports;
}

function selectBrowsers(key: string) {
  if (key === "all") return BROWSERS;
  const b = findBrowser(key);
  if (b === undefined) {
    throw new UsageError(`unknown browser "${key}" (available: ${BROWSERS.map((x) => x.key).join(", ")}, all)`);
  }
  return [b];
}

async function runCookies(args: CliArgs): Promise<CookieGroup[]> {
  const options = extractOptionsFor(args);
  const groups: CookieGroup[] = [];
  // Plaintext disclosure is the user's act, never the agent's: without a
  // terminal prompt or an explicit --yes, --reveal is refused BEFORE any
  // cookie is decrypted, so nothing can leak into the transcript.
  if (args.reveal) {
    const ok = await confirmPlaintext("cookies --reveal", {
      confirmed: args.force,
      question: "Print cookie values in PLAINTEXT? Type 'yes' to confirm, anything else aborts: ",
    });
    if (!ok) {
      process.stdout.write("aborted — no cookie values were revealed\n");
      throw new AbortedDisclosure();
    }
  }
  // Lifeline default: value output is MASKED unless the user explicitly passed
  // --reveal. Every reveal is audited (fingerprints only) and announced on
  // stderr so it cannot slip into a transcript unnoticed.
  const revealValues = args.reveal;
  let revealedCount = 0;
  for (const b of selectBrowsers(args.browser)) {
    const group: CookieGroup = { browser: b.key, profile: "*", cookies: [], errors: [] };
    if (args.countOnly) {
      if (b.kind === "chromium") {
        const { count, errors } = await countChromiumCookiesMatching(b, options);
        group.count = count;
        group.errors = errors;
      } else if (b.kind === "firefox") {
        const { cookies, errors } = extractFirefoxCookies(b, options);
        group.count = cookies.length;
        group.errors = errors;
      } else {
        const { cookies, errors } = extractSafariCookies(b, options);
        group.count = cookies.length;
        group.errors = errors;
      }
      groups.push(group);
      continue;
    }
    if (b.kind === "chromium") {
      const { cookies, errors } = await extractChromiumCookies(b, options);
      revealedCount += cookies.length;
      group.cookies = redactValues(cookies, !revealValues);
      group.errors = errors;
    } else if (b.kind === "firefox") {
      const { cookies, errors } = extractFirefoxCookies(b, options);
      revealedCount += cookies.length;
      group.cookies = redactValues(cookies, !revealValues);
      group.errors = errors;
    } else {
      const { cookies, errors } = extractSafariCookies(b, options);
      revealedCount += cookies.length;
      group.cookies = redactValues(cookies, !revealValues);
      group.errors = errors;
    }
    groups.push(group);
  }
  // EVERY cookie read is audited — names/counts only, never values (the
  // audit layer strips query strings and stores no cookie material by
  // construction). --reveal keeps its own, louder event below.
  {
    const total = groups.reduce((n, g) => n + (g.count ?? g.cookies.length), 0);
    new AuditLog().write({
      event: "cookie_read",
      detail: `browser=${args.browser} domains=${args.domains.join(",") || "*"} profiles=${args.profiles.join(",") || "*"} count=${total} countOnly=${args.countOnly} format=${args.format}`,
    });
  }
  if (revealValues && revealedCount > 0) {
    new AuditLog().write({
      event: "cookie-export",
      detail: `values revealed: ${revealedCount} cookie(s), browser=${args.browser}, domains=${args.domains.join(",") || "*"}, format=${args.format}`,
    });
    process.stderr.write(
      `read-cookies: ${revealedCount} cookie value(s) printed to stdout in PLAINTEXT — ` +
      `keep them out of logs, transcripts, and tickets.\n`,
    );
  }
  return groups;
}

function toHeader(groups: CookieGroup[]): string {
  const lines: string[] = [];
  for (const g of groups) {
    if (g.cookies.length === 0) continue;
    for (const err of g.errors) lines.push(`# error: ${g.browser}: ${err}`);
    lines.push(`# ${g.browser}`);
    const pairs = g.cookies.map((c) => `${c.name}=${c.value}`);
    lines.push(`Cookie: ${pairs.join("; ")}`);
  }
  return lines.join("\n");
}

function toNetscape(groups: CookieGroup[]): string {
  const lines = ["# Netscape HTTP Cookie File", "# domain\tincludeSubdomains\tpath\tsecure\texpiry\tname\tvalue"];
  for (const g of groups) {
    for (const c of g.cookies) {
      const domain = c.host;
      const includeSub = c.host.startsWith(".") ? "TRUE" : "FALSE";
      const expiry = c.expiresAt === null ? "0" : String(Math.floor(Date.parse(c.expiresAt) / 1000));
      lines.push(`${domain}\t${includeSub}\t${c.path}\t${c.secure ? "TRUE" : "FALSE"}\t${expiry}\t${c.name}\t${c.value}`);
    }
  }
  return lines.join("\n");
}

function parseHeaderFlag(raw: string): [string, string] {
  const idx = raw.indexOf(":");
  if (idx <= 0) {
    throw new UsageError(`--header expects "Name: value", got "${raw}"`);
  }
  return [raw.slice(0, idx).trim(), raw.slice(idx + 1).trim()];
}

function specFor(args: CliArgs): ProxyRequestSpec {
  if (args.url === "") {
    throw new UsageError("send requires --url <url>");
  }
  const headers: Record<string, string> = {};
  for (const raw of args.headers) {
    const [name, value] = parseHeaderFlag(raw);
    headers[name] = value;
  }
  if (args.jsonFlag && !Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) {
    headers["content-type"] = "application/json";
  }
  // Binary body: --data-binary @file reads byte-for-byte and ships as base64.
  let bodyBase64: string | undefined;
  if (args.dataBinary !== null) {
    if (args.dataBinary.startsWith("@")) {
      bodyBase64 = readFileSync(args.dataBinary.slice(1)).toString("base64");
    } else {
      bodyBase64 = Buffer.from(args.dataBinary, "utf8").toString("base64");
    }
  } else if (args.data !== null && args.data.startsWith("@")) {
    args.data = readFileSync(args.data.slice(1), "utf8");
  }
  const auth = args.authKey !== null
    ? { source: "local-storage" as const, origin: args.authOrigin ?? args.url, key: args.authKey, browser: args.authBrowser ?? undefined }
    : undefined;
  return {
    url: args.url,
    method: args.method,
    headers,
    params: args.params.length > 0 ? args.params : undefined,
    bodyBase64,
    auth,
    redactResponse: args.redact,
    scrubSecrets: args.scrub,
    retries: args.retries,
    browser: args.browser,
    profiles: args.profiles,
    includeExpired: args.includeExpired,
    body: bodyBase64 === undefined ? args.data : null,
    followRedirects: args.follow,
    maxRedirects: args.maxRedirects,
    timeoutMs: args.timeoutSec * 1000,
    saveTo: args.output ?? undefined,
  };
}

function formatText(response: ProxyResponse): string {
  const lines = [`HTTP ${response.status} ${response.statusText}`.trimEnd(), `url: ${response.url}`];
  for (const [name, value] of Object.entries(response.headers)) {
    lines.push(`${name}: ${value}`);
  }
  if (response.setCookieCount > 0) {
    lines.push(`(set-cookie dropped: ${response.setCookieCount})`);
  }
  if (response.redactedOccurrences > 0) {
    lines.push(`(injected credentials redacted from response: ${response.redactedOccurrences})`);
  }
  lines.push("");
  if (response.body !== null) lines.push(response.body);
  else if (response.bodyBase64 !== null) lines.push(`(binary body, base64) ${response.bodyBase64}`);
  else if (response.bytes > 0) lines.push(`(${response.bytes} bytes${response.truncated ? ", truncated" : ""})`);
  if (response.saved !== undefined) lines.push(`(body saved to file: ${response.saved})`);
  if (response.redirectChain.length > 0) {
    lines.push(`# redirects: ${response.redirectChain.map((r) => `${r.status} -> ${r.location}`).join(" | ")}`);
  }
  return lines.join("\n");
}

/** Real injector: reads the credential from the browser's localStorage. */
async function localCredentialInjector(auth: NonNullable<ProxyRequestSpec["auth"]>): Promise<string | null> {
  const b = findBrowser(auth.browser ?? "chrome");
  if (b === undefined || b.kind !== "chromium") return null;
  return scanLocalStorage(b.userDataDir, auth.origin)
    .keys.find((k) => k.key === auth.key)?.value ?? null;
}

/**
 * Resolve the local gate for one CLI request. `--token-file` from the command
 * line wins; otherwise the env credential, then the daemon token; a missing
 * policy file keeps allow-all. Denials become usage errors (exit 2) with the
 * policy reason, and are already written to the audit log by the gate.
 */
function gateFor(args: CliArgs, target: { url: string; authOrigin?: string | null }) {
  try {
    return gateLocalRequest(target, browserCookieGatherer, {
      tokenFile: args.tokenFileExplicit ? args.tokenFile : process.env.READ_COOKIES_TOKEN_FILE,
    });
  } catch (err) {
    if (err instanceof LocalGateDenied) throw new UsageError(err.message);
    throw err;
  }
}

async function runSend(args: CliArgs): Promise<number> {
  const spec = specFor(args);
  // The CLI path is governed by the SAME policy engine as the daemon: a
  // prompt-injected agent that shells out to `send` must not escape deny
  // rules, lockdown or token caps (see src/localgate.ts).
  const gate = gateFor(args, { url: spec.url, authOrigin: spec.auth?.origin ?? null });
  enforceScrubPolicy(gate, spec.url, spec.scrubSecrets, new AuditLog());
  let response;
  try {
    response = await executeProxiedRequest(spec, gate.gather, localCredentialInjector);
  } catch (err) {
    if (err instanceof LocalGateDenied) throw new UsageError(err.message);
    if (err instanceof CookieCapError) throw new UsageError(`policy denied: ${err.message}`);
    throw err;
  }
  // Every proxied request is audited — exactly like the daemon path — so
  // bypassing the daemon does not bypass the audit trail.
  auditRequest(new AuditLog(), {
    tokenFp: gate.tokenFp,
    tokenName: gate.tokenName,
    url: response.url,
    method: args.method,
    status: response.status,
    cookieCount: response.cookiesInjected.reduce((n, s) => n + s.count, 0),
    setCookieCount: response.setCookieCount,
    elapsedMs: response.elapsedMs,
    redactions: response.redactedOccurrences,
    detail: args.scrub === false ? "scrub=off" : undefined,
  });
  if (args.format === "text") {
    process.stdout.write(`${formatText(response)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(response, null, 2)}\n`);
  }
  return response.status < 400 ? 0 : 1;
}



// ============ credential platform commands ============

const PID_FILE = workspaceLayout().daemonPid;

function readPid(): { pid: number; port: number; startedAt: string } | null {
  if (!existsSync(PID_FILE)) return null;
  try {
    const info = JSON.parse(readFileSync(PID_FILE, "utf8"));
    try {
      process.kill(info.pid, 0);
      return info;
    } catch {
      return null; // stale
    }
  } catch {
    return null;
  }
}

function writePid(port: number): void {
  const dir = dirname(PID_FILE);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(PID_FILE, JSON.stringify({ pid: process.pid, port, startedAt: new Date().toISOString() }) + "\n");
}

function localPolicy() {
  return loadPolicy(process.env.READ_COOKIES_POLICY_FILE);
}

function runPolicy(args: CliArgs): number {
  const policy = localPolicy();
  const sub = positionalArg(1);
  const out = (o: unknown): void => {
    process.stdout.write(JSON.stringify(o, null, 2) + "\n");
  };
  if (sub === "show" || sub === undefined) {
    out(policy);
    return 0;
  }
  const mutate = (fn: (p: ReturnType<typeof localPolicy>) => ReturnType<typeof localPolicy>): number => {
    const next = fn(loadPolicy(process.env.READ_COOKIES_POLICY_FILE));
    savePolicy(next, process.env.READ_COOKIES_POLICY_FILE);
    out(next);
    return 0;
  };
  switch (sub) {
    case "set-default": {
      const v = positionalArg(2);
      if (v !== "allow" && v !== "deny") throw new UsageError("policy set-default expects allow|deny");
      return mutate((p2) => ({ ...p2, default: v }));
    }
    case "allow":
      return mutate((p2) => ({ ...p2, allow: [...new Set([...p2.allow, positionalArg(2)])] }));
    case "deny":
      return mutate((p2) => ({ ...p2, deny: [...new Set([...p2.deny, positionalArg(2)])] }));
    case "remove": {
      const d = positionalArg(2);
      return mutate((p2) => ({ ...p2, allow: p2.allow.filter((x) => x !== d), deny: p2.deny.filter((x) => x !== d) }));
    }
    case "route": {
      const op2 = positionalArg(2);
      if (op2 === "add") {
        const pattern = positionalArg(3);
        const verdict = positionalArg(4);
        if (verdict !== "allow" && verdict !== "deny") throw new UsageError("policy route add expects <pattern> <allow|deny> --paths /api/*");
        if (args.paths.length === 0) throw new UsageError("policy route add requires --paths /api/*,/other");
        return mutate((p2) => ({ ...p2, routes: [...(p2.routes ?? []), { pattern, paths: args.paths, verdict }] }));
      }
      if (op2 === "remove") {
        const pattern = positionalArg(3);
        return mutate((p2) => ({ ...p2, routes: (p2.routes ?? []).filter((rt) => rt.pattern !== pattern) }));
      }
      if (op2 === "list") { out((localPolicy().routes ?? [])); return 0; }
      throw new UsageError("policy route add <pattern> <allow|deny> --paths ... | remove <pattern> | list");
    }
    case "validate": {
      const errors = validatePolicy(policy);
      out({ valid: errors.length === 0, errors });
      return errors.length === 0 ? 0 : 1;
    }
    case "admin-proxy": {
      const mode = positionalArg(2);
      if (mode !== "on" && mode !== "off") throw new UsageError('policy admin-proxy expects "on" or "off"');
      return mutate((p2) => ({ ...p2, adminCanProxy: mode === "on" }));
    }
    case "scrub-required": {
      const mode = positionalArg(2);
      if (mode !== "on" && mode !== "off") throw new UsageError('policy scrub-required expects "on" or "off"');
      const result = mutate((p2) => ({ ...p2, scrubRequired: mode === "on" }));
      new AuditLog().write({ event: "policy_change", detail: `scrub-required ${mode}` });
      return result;
    }
    case "lockdown": {
      // One command for the "agents only get explicit scoped tokens" posture:
      // default deny + admin token confined to the management surface.
      // Revert with `policy set-default allow` + `policy admin-proxy on`.
      const next = loadPolicy(process.env.READ_COOKIES_POLICY_FILE);
      const locked = { ...next, default: "deny" as const, adminCanProxy: false };
      savePolicy(locked, process.env.READ_COOKIES_POLICY_FILE);
      new AuditLog().write({ event: "policy_change", detail: "lockdown: default=deny adminCanProxy=false" });
      out({ lockdown: true, default: "deny", adminCanProxy: false, note: "agents must hold an explicitly minted scoped token; admin token is management-only now" });
      return 0;
    }
    case "defaults": {
      const op2 = positionalArg(2);
      if (op2 === "show" || op2 === undefined) { out(policy.defaults ?? {}); return 0; }
      if (op2 === "clear") {
        return mutate((p2) => ({ ...p2, defaults: undefined }));
      }
      if (op2 === "set") {
        if (args.maxCookies === null && args.cookieNames.length === 0) {
          throw new UsageError("policy defaults set requires --max-cookies <n> and/or --cookie-names a,b");
        }
        return mutate((p2) => ({
          ...p2,
          defaults: {
            maxCookies: args.maxCookies ?? p2.defaults?.maxCookies ?? null,
            cookieNames: args.cookieNames.length > 0 ? args.cookieNames : p2.defaults?.cookieNames ?? null,
          },
        }));
      }
      throw new UsageError("policy defaults set --max-cookies <n> [--cookie-names a,b] | show | clear");
    }
    case "explain": {
      const host = positionalArg(2);
      let path = "/";
      try {
        const p = positionalArg(3);
        if (p !== "") path = p;
      } catch { /* path is optional */ }
      const entry = args.tokenName !== null ? policy.tokens.find((t) => t.name === args.tokenName) : undefined;
      if (args.tokenName !== null && entry === undefined) {
        throw new UsageError(`no token named "${args.tokenName}"`);
      }
      const x = explainPolicy(policy, {
        token: entry === undefined ? "simulated-caller" : "",
        isAdmin: args.asAdmin,
        ...(entry === undefined ? {} : { asEntry: entry }),
      }, host, path);
      out(x);
      return 0;
    }
    case "token": {
      const op = positionalArg(2);
      if (op === "add") {
        const name = positionalArg(3);
        if (args.domainsScope.length === 0) throw new UsageError("policy token add requires --domains a.com,b.com");
        const { policy: next, token, entry } = createScopedToken(loadPolicy(process.env.READ_COOKIES_POLICY_FILE), name, args.domainsScope, {
          expiresIn: args.expiresIn ?? undefined,
          maxRequests: args.maxRequests,
          rateLimitPerMin: args.rateLimitPerMin,
          paths: args.paths.length > 0 ? args.paths : null,
          maxCookies: args.maxCookies,
          cookieNames: args.cookieNames.length > 0 ? args.cookieNames : null,
        });
        savePolicy(next, process.env.READ_COOKIES_POLICY_FILE);
        out({ name, domains: args.domainsScope, token, entry, note: "token shown once; stored only as sha256" });
        return 0;
      }
      if (op === "list") { out(policy.tokens); return 0; }
      if (op === "rotate") {
        const name = positionalArg(3);
        const { policy: next, token } = rotateScopedToken(loadPolicy(process.env.READ_COOKIES_POLICY_FILE), name);
        savePolicy(next, process.env.READ_COOKIES_POLICY_FILE);
        out({ name, token, note: "rotated: new token shown once; the previous token is revoked immediately" });
        return 0;
      }
      if (op === "remove") {
        const name = positionalArg(3);
        return mutate((p2) => removeScopedToken(p2, name));
      }
      throw new UsageError("policy token add|list|rotate|remove");
    }
    default:
      throw new UsageError("policy show|set-default|allow|deny|remove|route|validate|token|admin-proxy|lockdown|defaults");
  }
}

function positionalArg(index: number): string {
  // positional args come after the command: e.g. `policy allow github.com`
  const positional = process.argv.slice(2).filter((a, i, arr) => {
    if (!a.startsWith("--")) {
      // skip values consumed by flags
      const prev = arr[i - 1];
      if (prev !== undefined && prev.startsWith("--")) return false;
      return true;
    }
    return false;
  });
  const v = positional[index];
  if (v === undefined) throw new UsageError(`missing argument #${index}`);
  return v;
}

/** Workspace storage ops: status / verify / backup / backups / restore. */
async function runStorage(args: CliArgs): Promise<number> {
  const duckdb = await isDuckDbAvailable();
  ensureWorkspace();
  const out = (o: unknown): void => {
    process.stdout.write(JSON.stringify(o, null, 2) + "\n");
  };
  const op = positionalArg(1);
  if (op === "verify" || op === undefined) {
    const report = verifyWorkspace();
    out(report);
    return report.ok ? 0 : 1;
  }
  if (op === "backup") {
    const keep = args.keep ?? 5;
    const info = backupWorkspace(workspaceRoot(), { keep });
    new AuditLog().write({ event: "storage_backup", detail: `backup=${info.name} files=${info.files} bytes=${info.bytes}` });
    out({ ...info, kept: `newest ${keep} backups are retained in ${workspaceLayout().backupsDir}` });
    return 0;
  }
  if (op === "backups") {
    out(listBackups());
    return 0;
  }
  if (op === "restore") {
    const name = positionalArg(2);
    if (!args.confirm) throw new UsageError("restore overwrites current workspace state — pass --confirm to acknowledge");
    const r = restoreBackup(name, { confirm: true });
    out({ ...r, note: "restore is additive: files created after the backup were left in place — run storage verify" });
    return 0;
  }
  // default: status
  const st = storageStatus(workspaceRoot(), duckdb);
  out(st);
  return 0;
}

/**
 * Agent authorization flow: request (agent) -> approve (user, mints the
 * TTL credential) -> status/revoke. See src/authorize.ts for semantics.
 */
async function runAuthorize(args: CliArgs): Promise<number> {
  const out = (o: unknown): void => {
    process.stdout.write(JSON.stringify(o, null, 2) + "\n");
  };
  const op = positionalArg(1);
  if (op === "request") {
    const agent = positionalArg(2);
    const r = requestAuthorization(agent, args.domainsScope);
    if (r.status === "valid") {
      out({ status: "valid", agent, expiresAt: r.binding?.expiresAt, daysLeft: r.binding?.daysLeft, note: "credential still within its validity window — no re-authorization needed" });
      return 0;
    }
    out({
      status: r.status,
      agent,
      code: r.code,
      note: `waiting for the user: run  read-cookies authorize approve ${agent} --days 7  (then retry with READ_COOKIES_TOKEN_FILE)`,
    });
    return 0;
  }
  if (op === "approve") {
    const agent = positionalArg(2);
    if (args.days === null) throw new UsageError("authorize approve requires --days <n> (credential validity, e.g. 7 or 30)");
    // The user must SEE what is about to be granted and confirm it. In a
    // non-interactive session (agents, scripts) confirmation must be explicit
    // via --yes; a silent TTY-less grant would defeat the whole flow.
    const preview = previewApproval(agent, {
      days: args.days,
      domains: args.domainsScope,
      maxCookies: args.maxCookies,
      cookieNames: args.cookieNames.length > 0 ? args.cookieNames : null,
    });
    if (preview.domains.length === 0) {
      throw new UsageError(`no domains for "${agent}" — pass --domains or have the agent include them in its request`);
    }
    process.stdout.write(renderGrantSummary(preview) + "\n");
    if (!args.force) {
      if (!process.stdin.isTTY) {
        throw new UsageError("refusing to grant without user confirmation in a non-interactive session — re-run with --yes after the user approved");
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      let answer = "";
      try {
        answer = (await rl.question("Confirm this grant? Type 'yes' to confirm, anything else aborts: ")).trim().toLowerCase();
      } catch {
        // stdin closed (Ctrl+D / EOF) at the prompt: abort cleanly, never crash
        rl.close();
        process.stdout.write("aborted (input closed) — nothing was granted\n");
        return 0;
      }
      rl.close();
      if (answer !== "yes" && answer !== "y") {
        process.stdout.write("aborted — nothing was granted\n");
        return 0;
      }
    }
    const r = approveAuthorization(agent, {
      days: args.days,
      domains: args.domainsScope,
      maxCookies: args.maxCookies,
      cookieNames: args.cookieNames.length > 0 ? args.cookieNames : null,
      expectedCode: args.code,
    });
    out({
      authorized: true,
      agent,
      expiresAt: r.binding.expiresAt,
      days: args.days,
      domains: r.binding.domains,
      maxCookies: r.binding.maxCookies,
      cookieNames: r.binding.cookieNames,
      tokenFile: r.tokenFile,
      note: "credential written (0600). Agent side: READ_COOKIES_TOKEN_FILE=<tokenFile> or --token-file; re-authorization required after expiry",
    });
    return 0;
  }
  if (op === "status") {
    try {
      const agent = positionalArg(2);
      const b = authorizationStatus(agent);
      if (b === null) {
        out({ agent, authorized: false, note: "no credential — run authorize request, then approve" });
        return 1;
      }
      out({ ...b, note: b.expired ? "EXPIRED — re-authorization required" : "valid within its window" });
      return b.expired ? 1 : 0;
    } catch (err) {
      if (!(err instanceof UsageError)) throw err;
    }
    const all = listAuthorizations();
    out(all);
    return 0;
  }
  if (op === "revoke") {
    const agent = positionalArg(2);
    const r = revokeAuthorization(agent);
    out({ agent, ...r, note: r.revoked ? "credential deleted; holders of the plaintext are cut off immediately" : "no credential existed" });
    return 0;
  }
  if (op === "prune") {
    out(pruneExpired());
    return 0;
  }
  throw new UsageError("authorize request <agent> [--domains a,b] | approve <agent> --days 7 [--code <id>] [--domains ...] [--max-cookies n] [--cookie-names a,b] | status [<agent>] | revoke <agent> | prune");
}

/** Cookie session snapshots: save/list/show/diff, values hashed never stored. */
function runSnapshot(args: CliArgs): number {
  const out = (o: unknown): void => {
    process.stdout.write(JSON.stringify(o, null, 2) + "\n");
  };
  const file = args.snapshotsFile ?? defaultSnapshotsFile();
  const op = positionalArg(1);
  if (op === "save") {
    const label = positionalArg(2);
    const entries = storeEntriesAsCookieEntries(defaultStoreFile()) as unknown as import("./types.ts").CookieEntry[];
    const snap = captureSnapshot(entries, label, args.snapshotDomain);
    saveSnapshot(snap, file);
    new AuditLog().write({ event: "snapshot-save", detail: `label=${label} cookies=${snap.cookies.length}${args.snapshotDomain !== null ? ` domain=${args.snapshotDomain}` : ""}` });
    out({ id: snap.id, label: snap.label, capturedAt: snap.capturedAt, domain: snap.domain, cookies: snap.cookies.length, file });
    return 0;
  }
  if (op === "list") {
    out(loadSnapshots(file).map((s) => ({ id: s.id, label: s.label, capturedAt: s.capturedAt, domain: s.domain, cookies: s.cookies.length })));
    return 0;
  }
  if (op === "show") {
    const s = getSnapshot(positionalArg(2), file);
    if (s === null) throw new UsageError(`snapshot "${positionalArg(2)}" not found`);
    out(s);
    return 0;
  }
  if (op === "diff") {
    const a = getSnapshot(positionalArg(2), file);
    if (a === null) throw new UsageError(`snapshot "${positionalArg(2)}" not found`);
    const b = getSnapshot(positionalArg(3), file);
    if (b === null) throw new UsageError(`snapshot "${positionalArg(3)}" not found`);
    const diff = diffSnapshots(a, b);
    out({
      before: { id: a.id, label: a.label },
      after: { id: b.id, label: b.label },
      summary: summarizeDiff(diff),
      added: diff.added,
      removed: diff.removed,
      changed: diff.changed,
      unchanged: diff.unchanged,
    });
    return 0;
  }
  throw new UsageError("snapshot save <label> [--snapshot-domain d] | list | show <id|label> | diff <a> <b>");
}

async function runAudit(args: CliArgs): Promise<number> {
  const log = new AuditLog();
  const sub = positionalArg(1);
  if (sub === "sync") {
    if (!(await isDuckDbAvailable())) {
      process.stderr.write("DuckDB driver not installed — the analytics copy needs the optional dependency:\n  npm install @duckdb/node-api\nThe JSONL audit trail keeps working without it.\n");
      return 1;
    }
    const layout = workspaceLayout();
    const store = await DuckAuditStore.open(layout.auditDuckdb);
    try {
      const r = await store.sync(log.all());
      const stored = await store.count();
      process.stdout.write(JSON.stringify({ ...r, stored, file: layout.auditDuckdb }) + "\n");
    } finally {
      store.closeSync();
    }
    return 0;
  }
  if (sub === "stats") {
    const by = args.groupBy ?? "event";
    if (!["event", "host", "method", "status"].includes(by)) throw new UsageError("audit stats --by expects event|host|method|status");
    const filter = auditFilterFrom(args);
    if (await isDuckDbAvailable()) {
      const layout = workspaceLayout();
      if (existsSync(layout.auditDuckdb)) {
        const store = await DuckAuditStore.open(layout.auditDuckdb);
        try {
          const groups = await store.aggregate(by as "event" | "host" | "method" | "status", filter);
          const total = groups.reduce((n, g) => n + g.count, 0);
          process.stdout.write(JSON.stringify({ by, source: "duckdb", total, groups }, null, 2) + "\n");
        } finally {
          store.closeSync();
        }
        return 0;
      }
    }
    const { groups, total } = log.groupBy(by as "event" | "host" | "tokenName" | "method" | "status", filter);
    process.stdout.write(JSON.stringify({ by, source: "jsonl", total, groups }, null, 2) + "\n");
    return 0;
  }
  if (sub === "clear") {
    log.clear();
    process.stdout.write("audit log cleared\n");
    return 0;
  }
  if (sub === "anchor") {
    const op = positionalArg(2);
    const layout = workspaceLayout();
    const out = (o: unknown): string => JSON.stringify(o, null, 2) + "\n";
    if (op === "status") {
      process.stdout.write(out(anchorStatus(layout, log)));
      return 0;
    }
    if (op === "sign") {
      const anchor = signAnchor(layout, log.summary());
      log.write({ event: "audit-anchor-sign", detail: `head=${anchor.head.slice(0, 12)} tail=${anchor.tail.slice(0, 12)} count=${anchor.count}` });
      process.stdout.write(out({ signed: true, signedAt: anchor.signedAt, head: anchor.head, tail: anchor.tail, count: anchor.count, file: layout.auditAnchor }));
      return 0;
    }
    if (op === "export") {
      const path = args.out2 ?? positionalArg(3);
      const witness = exportWitness(path, layout, log);
      process.stdout.write(out({ written: path, exportedAt: witness.exportedAt, head: witness.head, tail: witness.tail, count: witness.count }));
      return 0;
    }
    if (op === "compare") {
      const path = args.out2 ?? positionalArg(3);
      const verdict = compareWitness(readWitnessFile(path), layout, log);
      process.stdout.write(out(verdict));
      return verdict.ok ? 0 : 1;
    }
    if (op === "import") {
      const path = args.out2 ?? positionalArg(3);
      const witness = importWitness(path, layout);
      process.stdout.write(out({ imported: path, head: witness.head, tail: witness.tail, count: witness.count, stored: layout.auditWitness }));
      return 0;
    }
    throw new UsageError("audit anchor status|sign|export <file>|compare <file>|import <file>");
  }
  if (sub === "verify") {
    const verdict = log.verify();
    let anchor;
    try {
      anchor = verifyAnchor(workspaceLayout(), log);
    } catch (err) {
      anchor = { ok: false, status: "anchor-corrupt" as const, reason: err instanceof Error ? err.message : String(err) };
    }
    const combined = { ok: verdict.ok && anchor.ok, chain: verdict, anchor };
    process.stdout.write(JSON.stringify(combined, null, 2) + "\n");
    return combined.ok ? 0 : 1;
  }
  if (sub === "report") {
    const report = buildReport(log, auditFilterFrom(args));
    // --format json stays JSON; everything else renders Markdown (html via --format html is not in the enum, so: --format text/header/netscape all mean Markdown here)
    const format = args.format === "json" ? "json" : "md";
    const text = format === "json" ? JSON.stringify(report, null, 2) + "\n" : renderMarkdown(report);
    if (args.out2 !== null) {
      writeFileSync(args.out2, text, { mode: 0o600 });
      process.stdout.write(JSON.stringify({ written: args.out2, format, events: report.totals.events }) + "\n");
    } else {
      process.stdout.write(text);
    }
    return 0;
  }
  // default (and explicit "show"): filtered view
  const filter = auditFilterFrom(args);
  const events = log.query(filter);
  if (positionalArg(1) === "query") {
    if (args.groupBy !== null) {
      const { groups, total } = log.groupBy(args.groupBy as "event" | "host" | "tokenName" | "method" | "status", filter);
      process.stdout.write(JSON.stringify({ groupBy: args.groupBy, total, groups }, null, 2) + "\n");
      return 0;
    }
    if (args.exportFile !== null) {
      const csv = auditEventsToCsv(events);
      writeFileSync(args.exportFile, csv, { mode: 0o600 });
      process.stdout.write(JSON.stringify({ exported: events.length, file: args.exportFile, format: "csv", note: "sanitized fields only — the audit layer never stored values" }) + "\n");
      return 0;
    }
  }
  process.stdout.write(JSON.stringify(events, null, 2) + "\n");
  return 0;
}

/** Shared filter construction for `audit show` and `audit query`. */
function auditFilterFrom(args: CliArgs): import("./audit.ts").AuditFilter {
  const since = args.since !== null
    ? (/^\d+[smhd]$/.test(args.since) ? new Date(Date.now() - parseDuration(args.since)).toISOString() : args.since)
    : undefined;
  return auditFilterFromOptions({
    event: args.auditEvent ?? undefined,
    host: args.auditHost ?? undefined,
    tokenName: args.auditTokenName ?? undefined,
    since,
    until: args.until ?? undefined,
    method: args.auditMethod ?? undefined,
    status: args.status ?? undefined,
    redactionsMin: args.redactionsMin ?? undefined,
    detail: args.detail ?? undefined,
    limit: args.limit,
  });
}

// Audit CSV/filter builders live in the audit module now; re-exported here
// for backwards compatibility (tests and tooling import them from cli).
export { auditEventsToCsv as eventsToCsv, AUDIT_CSV_COLUMNS as CSV_COLUMNS, auditFilterFromOptions } from "./audit.ts";
import { auditEventsToCsv, auditFilterFromOptions } from "./audit.ts";

async function runCheck(args: CliArgs): Promise<number> {
  if (args.url === "") throw new UsageError("check requires --url <url>");
  const rules = {
    expectStatus: args.expectStatus ?? 200,
    indicators: args.indicators,
    notIndicators: args.notIndicators,
  };
  const gate = gateFor(args, { url: args.url });
  let response;
  try {
    response = await executeProxiedRequest({
      url: args.url, browser: args.browser, profiles: args.profiles,
      followRedirects: true, redactResponse: true,
    }, gate.gather);
  } catch (err) {
    if (err instanceof LocalGateDenied) throw new UsageError(err.message);
    if (err instanceof CookieCapError) throw new UsageError(`policy denied: ${err.message}`);
    throw err;
  }
  const result = evaluateCheck(response, rules);
  auditRequest(new AuditLog(), {
    tokenFp: gate.tokenFp,
    tokenName: gate.tokenName,
    url: args.url,
    method: "CHECK",
    status: response.status,
    cookieCount: response.cookiesInjected.reduce((n, s) => n + s.count, 0),
    setCookieCount: response.setCookieCount,
    elapsedMs: response.elapsedMs,
    redactions: response.redactedOccurrences,
    detail: `loggedIn=${String(result.loggedIn)}`,
    event: "check",
  });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  return result.loggedIn === false ? 1 : 0;
}

async function runKeys(args: CliArgs): Promise<number> {
  if (args.authOrigin === null) throw new UsageError("keys requires --auth-origin <origin>");
  const b = findBrowser(args.browser);
  if (b === undefined || b.kind !== "chromium") throw new UsageError("keys requires a Chromium-family --browser");
  // Values are credentials: the default view is NAMES + length fingerprints.
  // Plaintext needs --reveal (the user explicitly asked for it), plus the same
  // interactive confirmation `authorize approve` uses — an agent running in a
  // shell cannot silently pull Bearer tokens into its context.
  const reveal = args.reveal;
  if (reveal) {
    // Same gate as `cookies --reveal` / plaintext export: one implementation
    // (confirm.ts) decides whether the user consented, so a future change to
    // the prompt cannot drift between the three disclosure surfaces.
    const ok = await confirmPlaintext("localStorage values", {
      confirmed: args.force,
      question: "Print local storage values in PLAINTEXT? Type 'yes' to confirm, anything else aborts: ",
    });
    if (!ok) {
      process.stdout.write("aborted — no values were revealed\n");
      return 0;
    }
  }
  const { keys, corruptBlocks, filesScanned } = scanLocalStorage(b.userDataDir, args.authOrigin);
  new AuditLog().write({
    event: "keys_read",
    detail: `browser=${args.browser} origin=${args.authOrigin} keys=${keys.length} corruptBlocks=${corruptBlocks} revealed=${reveal}`,
  });
  if (reveal && keys.length > 0) {
    process.stderr.write(`read-cookies: ${keys.length} localStorage value(s) printed to stdout in PLAINTEXT — keep them out of logs, transcripts, and tickets.\n`);
  }
  // Masked unless the user asked for plaintext: --reveal is the only switch.
  // (`--redact` is accepted on every command but adds nothing here — masks are
  // the default already — so it must never be the thing that reveals.)
  const out = reveal ? keys : maskKeyValues(keys);
  process.stdout.write(JSON.stringify({ origin: args.authOrigin, filesScanned, corruptBlocks, revealed: reveal, keys: out }, null, 2) + "\n");
  return 0;
}

async function runExport(args: CliArgs): Promise<number> {
  if (!args.confirm) throw new UsageError("export moves credentials — pass --confirm to acknowledge");
  // A passphrase-encrypted export stays unreadable without the key; a
  // plaintext export hands the cookies to anyone who can read the file, so
  // it needs the same consent as --reveal.
  if (args.passphrase === null || args.passphrase === "") {
    const ok = await confirmPlaintext("plaintext export", {
      confirmed: args.force,
      question: "Write cookie values to a PLAINTEXT file? Type 'yes' to confirm, anything else aborts: ",
    });
    if (!ok) {
      process.stdout.write("aborted — nothing was exported\n");
      return 0;
    }
  }
  const options = { domains: args.domains, names: [], profiles: args.profiles, includeExpired: args.includeExpired, limit: 0, redact: false };
  const entries: StoreEntry[] = [];
  for (const b of selectBrowsers(args.browser)) {
    const found = await collectBrowserCookies(b, options);
    for (const c of found) {
      entries.push({
        host: c.host, name: c.name, value: c.value, path: c.path,
        secure: c.secure, httpOnly: c.httpOnly, expiresAt: c.expiresAt,
        importedFrom: `${b.key}/${c.profile}`, importedAt: new Date().toISOString(),
      });
    }
  }
  const out = args.output ?? "read-cookies-export.json";
  if (args.passphrase !== null && args.passphrase !== "") {
    const enc = encryptWithPassphrase(entries, args.passphrase);
    writeFileSync(out, JSON.stringify(enc, null, 2) + "\n");
    process.stdout.write(JSON.stringify({ exported: entries.length, file: out, encrypted: true }) + "\n");
    new AuditLog().write({ event: "export", detail: `${entries.length} cookies -> ${out} (encrypted)` });
    return 0;
  }
  writeFileSync(out, JSON.stringify(entries, null, 2) + "\n");
  process.stdout.write(JSON.stringify({ exported: entries.length, file: out, note: "plaintext JSON — protect or delete the file" }) + "\n");
  new AuditLog().write({ event: "export", host: args.domains[0], detail: `${entries.length} cookies -> ${out}` });
  return 0;
}

async function collectBrowserCookies(b: (typeof BROWSERS)[number], options: ExtractOptions): Promise<CookieEntry[]> {
  if (b.kind === "chromium") {
    const { cookies } = await extractChromiumCookies(b, options);
    return cookies;
  }
  if (b.kind === "firefox") return extractFirefoxCookies(b, options).cookies;
  return extractSafariCookies(b, options).cookies;
}

function runImport(args: CliArgs): number {
  const src = args.inFile ?? "read-cookies-export.json";
  const parsed = JSON.parse(readFileSync(src, "utf8")) as
    | { kdf: "scrypt" }
    | { host: string; name: string; value: string; path: string; secure: boolean; httpOnly: boolean; expiresAt: string | null; importedFrom?: string }[];
  let raw: { host: string; name: string; value: string; path: string; secure: boolean; httpOnly: boolean; expiresAt: string | null; importedFrom?: string }[];
  if (!Array.isArray(parsed) && (parsed as { kdf: "scrypt" }).kdf === "scrypt") {
    if (args.passphrase === null || args.passphrase === "") {
      throw new UsageError("this export is passphrase-encrypted; pass --passphrase");
    }
    raw = decryptWithPassphrase(parsed as unknown as EncryptedFile, args.passphrase);
  } else {
    raw = parsed as typeof raw;
  }
  const storeFile = storeFilePath(args.store ?? undefined);
  const now = new Date().toISOString();
  const incoming: StoreEntry[] = raw.map((e) => ({
    host: e.host, name: e.name, value: e.value, path: e.path,
    secure: e.secure, httpOnly: e.httpOnly, expiresAt: e.expiresAt,
    importedFrom: e.importedFrom, importedAt: now,
  }));
  const { added, replaced, skipped } = importEntries(incoming, { file: storeFile, mode: args.mergeMode });
  process.stdout.write(JSON.stringify({
    imported: added, replaced, skipped,
    mode: args.mergeMode,
    store: args.store === null || args.store === "" || args.store === "default"
      ? "default (encrypted at rest, AES-256-GCM)"
      : `${args.store} (encrypted at rest, AES-256-GCM)`,
  }) + "\n");
  new AuditLog().write({ event: "import", detail: `mode=${args.mergeMode} added=${added} replaced=${replaced} skipped=${skipped} store=${args.store ?? "default"}` });
  return 0;
}

function runKeepalive(args: CliArgs): number {
  const file = workspaceLayout().keepaliveJobs;
  const op = positionalArg(1);
  let config = loadConfig(file);
  switch (op) {
    case "add": {
      if (args.url === "") throw new UsageError("keepalive add requires --url");
      const name = args.jobName ?? new URL(args.url).hostname;
      const job = {
        name,
        url: args.url, browser: args.browser,
        intervalMinutes: args.intervalMinutes,
        expectStatus: args.expectStatus ?? undefined,
        indicators: args.indicators.length > 0 ? args.indicators : undefined,
        notIndicators: args.notIndicators.length > 0 ? args.notIndicators : undefined,
      };
      config = addJob(loadConfig(file), { ...job, lastRunAt: null });
      break;
    }
    case "remove":
      if (args.jobName === null) throw new UsageError("keepalive remove requires --job <name>");
      config = removeJob(config, args.jobName);
      break;
    case "list":
      process.stdout.write(JSON.stringify(config.jobs, null, 2) + "\n");
      return 0;
    case "history": {
      const history = loadHistory();
      const jobName = args.jobName;
      const filtered = jobName !== null
        ? { [jobName]: history[jobName] ?? [] }
        : Object.fromEntries(Object.entries(history).map(([k, v]) => [k, v.slice(-args.limit)]));
      process.stdout.write(JSON.stringify(filtered, null, 2) + "\n");
      return 0;
    }
    case "alert": {
      const sub = positionalArg(2);
      if (sub === "url") {
        const url = positionalArg(3);
        config = { ...config, alert: { ...(config.alert ?? {}), url } };
      } else if (sub === "command") {
        const command = positionalArg(3).split(/\s+/).filter((x) => x !== "");
        config = { ...config, alert: { ...(config.alert ?? {}), command } };
      } else if (sub === "every") {
        const every = Number(positionalArg(3));
        if (!Number.isInteger(every) || every <= 0) throw new UsageError("keepalive alert every expects a positive integer");
        config = { ...config, alert: { ...(config.alert ?? {}), alertEvery: every } };
      } else if (sub === "clear") {
        config = { ...config, alert: undefined };
      } else {
        throw new UsageError("keepalive alert url <url> | command <argv> | every <n> | clear");
      }
      saveConfig(config, file);
      const alert: KeepaliveAlertConfig | undefined = config.alert;
      process.stdout.write(JSON.stringify({ alert: alert ?? null, note: "failures page the hook on ok->fail transition and every alertEvery-th consecutive failure" }) + "\n");
      return 0;
    }
    default:
      throw new UsageError("keepalive add|remove|list|history|alert");
  }
  saveConfig(config, file);
  process.stdout.write(JSON.stringify(config.jobs, null, 2) + "\n");
  return 0;
}

function runStatus(): number {
  const pid = readPid();
  process.stdout.write(JSON.stringify({
    daemon: pid === null ? "not running" : {
      pid: pid.pid,
      port: pid.port,
      startedAt: pid.startedAt,
      uptimeSec: Math.floor((Date.now() - Date.parse(pid.startedAt)) / 1000),
    },
    policy: localPolicy(),
    policyFile: process.env.READ_COOKIES_POLICY_FILE ?? "~/.read-cookies/policy.json (defaults: allow-all)",
    auditChain: new AuditLog().verify(),
    portableStores: listStores().map((st) => ({ name: st.name, entries: loadStore(st.file).length })),
    keepaliveJobs: loadConfig().jobs.length,
    keepaliveHistory: Object.fromEntries(Object.entries(loadHistory()).map(([k, v]) => [k, { runs: v.length, last: v[v.length - 1] ?? null }])),
  }, null, 2) + "\n");
  return 0;
}

function runStop(): number {
  const pid = readPid();
  if (pid === null) {
    process.stdout.write("read-cookies daemon: not running\n");
    return 0;
  }
  process.kill(pid.pid, "SIGTERM");
  const { rmSync } = require("node:fs") as typeof import("node:fs");
  process.stdout.write(`read-cookies daemon stopped (pid ${pid.pid})\n`);
  try { rmSync(PID_FILE); } catch { /* already gone */ }
  return 0;
}

function runInstallService(args: CliArgs): number {
  const path = installService({ nodePath: process.execPath, skillDir: dirname(process.argv[1] ?? "."), port: args.servicePort });
  process.stdout.write(`installed LaunchAgent: ${path}\nlaunchctl bootstrap done; daemon starts at login\n`);
  return 0;
}

function runUninstallService(): number {
  uninstallService();
  process.stdout.write("LaunchAgent removed\n");
  return 0;
}

function runMcp(): number {
  const policy = loadPolicy(process.env.READ_COOKIES_POLICY_FILE);
  startMcpServer({
    policy,
    audit: new AuditLog(),
    gather: browserCookieGatherer,
  });
  return 0; // unreachable: startMcpServer exits the process itself
}

async function runServe(args: CliArgs): Promise<number> {
  const existing = readPid();
  if (existing !== null && !args.rotateToken) {
    process.stdout.write(JSON.stringify({ status: "already-running", pid: existing.pid, port: existing.port }) + "\n");
    return 0;
  }
  const audit = new AuditLog();
  const server = await startServer({ port: args.port, tokenFile: args.tokenFile, rotateToken: args.rotateToken, policyFile: process.env.READ_COOKIES_POLICY_FILE, audit, stores: args.stores });
  writePid(server.port);
  const stopScheduler = startScheduler(join(dirname(PID_FILE), "keepalive.json"), {
    onResult: (job, result) => {
      audit.write({
        event: "keepalive", host: job.url, detail: `job=${job.name} loggedIn=${String(result.loggedIn)} ${result.failed.join(",")}`.trim(),
      });
    },
  });
  process.stdout.write(`read-cookies daemon listening on http://127.0.0.1:${server.port}\n`);
  process.stdout.write(`bearer token file: ${server.tokenFile}\n`);
  process.stdout.write(`policy: ${policySummary(server.policy)}\n`);
  process.stdout.write(`API docs: docs/api.md — send Authorization: Bearer $(cat ${server.tokenFile})\n`);
  process.stdout.write("press Ctrl-C to stop\n");
  return await new Promise<number>((resolve) => {
    const shutdown = (): void => {
      stopScheduler();
      audit.write({ event: "shutdown", detail: `uptimeSec=${server.stats().uptimeSec} requestsServed=${server.stats().requestsServed}` });
      try { rmSyncSafe(PID_FILE); } catch { /* gone */ }
      void server.close().then(() => resolve(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

function runStore(args: CliArgs): number {
  const op = positionalArg(1);
  if (op === "list") {
    const stores = listStores().map((st) => {
      try {
        return { name: st.name, file: st.file, entries: loadStore(st.file).length };
      } catch (err) {
        return { name: st.name, file: st.file, error: err instanceof Error ? err.message : String(err) };
      }
    });
    process.stdout.write(JSON.stringify(stores, null, 2) + "\n");
    return 0;
  }
  if (op === "rotate-key") {
    const file = args.store !== null && args.store !== "" && args.store !== "default" ? storeFilePath(args.store) : undefined;
    const result = rotateStoreKey({ file });
    new AuditLog().write({ event: "store_key_rotation", detail: `entries=${result.entries} keySource=${result.keySource} store=${args.store ?? "default"}` });
    process.stdout.write(JSON.stringify({ rotated: true, entries: result.entries, keySource: result.keySource, note: "store re-encrypted with a fresh 32-byte key" }) + "\n");
    return 0;
  }
  throw new UsageError("store list | store rotate-key [--store <name>]");
}

function policySummary(policy: ReturnType<typeof loadPolicy>): string {
  const parts = [`default=${policy.default}`];
  if (policy.deny.length > 0) parts.push(`deny=[${policy.deny.join(", ")}]`);
  if (policy.allow.length > 0) parts.push(`allow=[${policy.allow.join(", ")}]`);
  if (policy.tokens.length > 0) parts.push(`scopedTokens=${policy.tokens.length}`);
  return parts.join(", ");
}

function rmSyncSafe(path: string): void {
  const { rmSync } = require("node:fs") as typeof import("node:fs");
  rmSync(path, { force: true });
}

async function main(): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`error: ${err.message}\n\n${USAGE}`);
      return 2;
    }
    throw err;
  }
  if (args.version) {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    let version = "unknown";
    try { version = (JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string }).version ?? version; } catch { /* dev checkout */ }
    process.stdout.write(`read-cookies ${version}\n`);
    return 0;
  }
  if (args.help || args.command === "") {
    process.stdout.write(USAGE);
    return 0;
  }

  try {
    if (args.command === "list") {
      const reports = await runList(args);
      process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
      return reports.some((r) => r.detected) ? 0 : 1;
    }

    if (args.command === "send") {
      return await runSend(args);
    }

    if (args.command === "serve") {
      return await runServe(args);
    }

    if (args.command === "check") return await runCheck(args);
    if (args.command === "status") return runStatus();
    if (args.command === "stop") return runStop();
    if (args.command === "policy") return runPolicy(args);
    if (args.command === "store") return runStore(args);
    if (args.command === "audit") return await runAudit(args);
    if (args.command === "snapshot") return runSnapshot(args);
    if (args.command === "authorize") return await runAuthorize(args);
    if (args.command === "storage") return await runStorage(args);
    if (args.command === "keys") return await runKeys(args);
    if (args.command === "export") return await runExport(args);
    if (args.command === "import") return runImport(args);
    if (args.command === "keepalive") return runKeepalive(args);
    if (args.command === "install-service") return runInstallService(args);
    if (args.command === "uninstall-service") return runUninstallService();
    if (args.command === "mcp") {
      runMcp();
      return await new Promise<number>(() => { /* exits via stdin close */ });
    }

    const groups = await runCookies(args);
    const total = groups.reduce((n, g) => n + (args.countOnly ? (g.count ?? 0) : g.cookies.length), 0);
    const errors = groups.flatMap((g) => g.errors);
    if (args.countOnly || args.format === "json") {
      process.stdout.write(`${JSON.stringify({ total, errors, browsers: groups }, null, 2)}\n`);
    } else if (args.format === "header") {
      const out = toHeader(groups);
      if (out !== "") process.stdout.write(`${out}\n`);
    } else {
      const out = toNetscape(groups);
      if (out !== "") process.stdout.write(`${out}\n`);
    }
    if (total === 0 && errors.length > 0) return 1;
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`error: ${err.message}\n\n${USAGE}`);
      return 2;
    }
    if (err instanceof ConfirmationRequired) {
      process.stderr.write(`error: ${err.message}\n`);
      return 2;
    }
    if (err instanceof AbortedDisclosure) {
      return 0;
    }
    throw err;
  }
}

// Only auto-run when executed directly (node src/cli.ts ...); importing this
// module (tests, tooling) must stay side-effect free.
const invokedDirectly = process.argv[1] !== undefined
  && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
      process.exit(1);
    });
}

export {};
