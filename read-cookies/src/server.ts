/**
 * Local HTTP daemon exposing the cookie-proxy to any language on this machine.
 *
 * Security model:
 * - Binds 127.0.0.1 only; never a public interface.
 * - Bearer-token auth with two tiers: the admin token (full access) and
 *   named scoped tokens (policy.json) restricted to their domain patterns.
 * - Domain policy is enforced on every credential-touching endpoint;
 *   denials are audited as well as approvals.
 * - Every operation is written to the audit log: token fingerprint, host,
 *   path (query stripped), cookie counts. Cookie values never appear.
 * - No endpoint ever returns cookie names or values.
 *
 * Endpoints:
 *   GET  /health            → {"ok":true,...} (no auth; readiness probe)
 *   POST /v1/request        → body: ProxyRequestSpec JSON; returns ProxyResponse
 *   POST /v1/cookies/count  → body: {"browser?","domain?"}; returns counts only
 *   POST /v1/check          → body: {url, expectStatus?, indicators?, ...};
 *                             returns tri-state session health (no values)
 */
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { executeProxiedRequest, type ProxyRequestSpec, type CookieGatherer, browserCookieGatherer } from "./httpproxy.ts";
import { findBrowser, BROWSERS } from "./browsers.ts";
import { countChromiumCookiesMatching } from "./chromium.ts";
import { extractFirefoxCookies } from "./firefox.ts";
import { extractSafariCookies } from "./safari.ts";
import { loadPolicy, evaluate, watchPolicy, tokenFingerprint, hashToken, chargeUsage, effectiveCookieControls, CookieCapError, SCRUB_REQUIRED_MESSAGE, type Policy, type TokenEntry } from "./policy.ts";
import { AuditLog, auditRequest, type AuditFilter } from "./audit.ts";
import { buildReport } from "./report.ts";
import { explainPolicy } from "./policyexplain.ts";
import { evaluateCheck, type CheckRules, type CheckResult } from "./sessioncheck.ts";
import { Metrics } from "./metrics.ts";
import { createStderrLogger, writeLog, type Logger } from "./structlog.ts";
import { storeEntriesAsCookieEntries, storeFilePath } from "./portablestore.ts";
import type { CookieEntry } from "./types.ts";
import { workspaceLayout } from "./workspace.ts";

/**
 * Per-request gather wrapper enforcing a scoped token's cookie quantity
 * controls: the name allowlist narrows candidates first, then the cap is
 * checked against the narrowed set. Exceeding the cap throws CookieCapError
 * (mapped to 403 by the caller) — never a silent truncate, because a
 * truncated injection changes what the target site sees without telling the
 * agent why.
 */
function withCookieControls(base: CookieGatherer, policy: Policy, entry: TokenEntry | null): CookieGatherer {
  if (entry === null) return base;
  const { maxCookies, cookieNames } = effectiveCookieControls(policy, entry);
  if (maxCookies === null && (cookieNames === null || cookieNames.length === 0)) return base;
  return async (target, spec) => {
    const gathered = await base(target, spec);
    let entries = gathered.entries;
    if (cookieNames !== null && cookieNames.length > 0) {
      entries = entries.filter((e) => cookieNames.includes(e.name));
    }
    if (maxCookies !== null && entries.length > maxCookies) {
      throw new CookieCapError(maxCookies, entries.length);
    }
    return { entries };
  };
}

export const DEFAULT_PORT = 7666;
/**
 * Default bearer-token path. A function, not a load-time constant: the
 * workspace rules in src/workspace.ts require every path to resolve at call
 * time so READ_COOKIES_HOME (tests, multi-instance setups) still wins.
 */
export function defaultTokenFile(): string {
  return workspaceLayout().token;
}
const MAX_BODY_BYTES = 10 << 20;

export interface ServerOptions {
  port?: number;
  host?: string;
  tokenFile?: string;
  /** regenerate the auth token on start */
  rotateToken?: boolean;
  /** supply the bearer token directly (tests); skips the token file */
  token?: string;
  /** policy source; a missing file means "allow everything" (opt-in hardening) */
  policyFile?: string;
  /** audit sink; a default JSONL log under READ_COOKIES_HOME */
  audit?: AuditLog;
  /** disable audit writing (tests) */
  disableAudit?: boolean;
  /** force response-body redaction for every proxied request */
  redactAllResponses?: boolean;
  /** ceiling for concurrent proxied requests; excess gets 503 (default 8) */
  maxConcurrent?: number;
  /** named portable stores merged into the injection pool (default: only the default store) */
  stores?: string[];
  /** stderr log rendering: "text" (default) or "json" */
  logFormat?: "text" | "json";
  /** injectable cookie source for tests */
  gather?: CookieGatherer;
}

export interface RunningServer {
  port: number;
  /** the loopback address actually bound (127.0.0.1, localhost or ::1) */
  host: string;
  tokenFile: string;
  token: string;
  policy: Policy;
  audit: AuditLog;
  close: () => Promise<void>;
  /** live counters — no secrets, safe for dashboards */
  stats: () => { uptimeSec: number; requestsServed: number; inFlight: number };
  /** metrics collector (Prometheus text via /v1/metrics) */
  metrics: Metrics;
}

function loadOrCreateToken(tokenFile: string, rotate = false): string {
  if (!rotate && existsSync(tokenFile)) {
    const existing = readFileSync(tokenFile, "utf8").trim();
    if (existing.length >= 16) return existing;
  }
  const token = randomBytes(32).toString("base64url");
  mkdirSync(dirname(tokenFile), { recursive: true, mode: 0o700 });
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  chmodSync(tokenFile, 0o600);
  return token;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload, null, 2));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export async function countCookies(browser: string | undefined, domain: string | undefined, ctx: { audit: AuditLog; tokenFp: string; tokenName: string | null }): Promise<{ total: number; browsers: { browser: string; count: number }[]; errors: string[] }> {
  const opts = { domains: domain !== undefined ? [domain] : [], names: [], profiles: [], includeExpired: false, limit: 0, redact: false };
  const keys = browser !== undefined && browser !== "all" ? [browser] : BROWSERS.map((b) => b.key);
  const perBrowser: { browser: string; count: number }[] = [];
  const errors: string[] = [];
  let total = 0;
  for (const key of keys) {
    const b = findBrowser(key);
    if (b === undefined) continue;
    if (b.kind === "chromium") {
      const { count, errors: errs } = await countChromiumCookiesMatching(b, opts);
      errors.push(...errs.map((e) => `${b.key}: ${e}`));
      perBrowser.push({ browser: key, count });
      total += count;
    } else if (b.kind === "firefox") {
      const { cookies, errors: errs } = extractFirefoxCookies(b, opts);
      errors.push(...errs.map((e) => `${b.key}: ${e}`));
      perBrowser.push({ browser: key, count: cookies.length });
      total += cookies.length;
    } else {
      const { cookies, errors: errs } = extractSafariCookies(b, opts);
      errors.push(...errs.map((e) => `${b.key}: ${e}`));
      perBrowser.push({ browser: key, count: cookies.length });
      total += cookies.length;
    }
  }
  ctx.audit.write({
    event: "count", tokenFp: ctx.tokenFp, tokenName: ctx.tokenName,
    host: domain, cookieCount: total,
  });
  return { total, browsers: perBrowser, errors };
}

export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  // Loopback-only is a hard invariant, not a default: any other value is
  // rejected outright so a caller can never expose cookie injection to the
  // LAN, not even by accident.
  const host = options.host ?? "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
    throw new Error(`refusing to bind non-loopback address "${host}" — the cookie daemon is local-only by design (allowed: 127.0.0.1, localhost, ::1)`);
  }
  const requestedPort = options.port ?? DEFAULT_PORT;
  const tokenFile = options.tokenFile ?? defaultTokenFile();
  const token = options.token ?? loadOrCreateToken(tokenFile, options.rotateToken ?? false);
  const gather = options.gather ?? browserCookieGatherer;
  let policy = loadPolicy(options.policyFile);
  const audit = options.audit ?? new AuditLog({ enabled: !options.disableAudit });
  // Hot reload: editing policy.json takes effect without a daemon restart.
  // Denials and approvals around the switch are both audited.
  const stopPolicyWatch = watchPolicy(options.policyFile, (next) => {
    const detail = `default=${next.default} deny=${next.deny.length} allow=${next.allow.length} routes=${next.routes?.length ?? 0} tokens=${next.tokens.length}`;
    audit.write({ event: "policy_reload", detail });
    policy = next;
  });
  const startedAt = Date.now();
  const maxConcurrent = options.maxConcurrent ?? 8;
  let inFlight = 0;
  let served = 0;
  let reqCounter = 0;
  const metrics = new Metrics();
  const logger: Logger = createStderrLogger(options.logFormat);
  // Named-store injection: extra portable stores merged into the candidate
  // pool per hop. Entries carry their own host, and executeProxiedRequest
  // re-scopes every candidate against the hop URL, so a store entry can never
  // leak cross-domain. Short TTL cache keeps multi-hop requests from
  // re-decrypting the store on every hop while staying fresh (30s).
  const extraStores = (options.stores ?? []).map((n) => n.trim()).filter((n) => n !== "" && n !== "default");
  let storeCache: { at: number; entries: CookieEntry[] } | null = null;
  const loadExtraStoreEntries = (): CookieEntry[] => {
    if (extraStores.length === 0) return [];
    const now = Date.now();
    if (storeCache === null || now - storeCache.at > 30_000) {
      const entries: CookieEntry[] = [];
      for (const name of extraStores) {
        try {
          entries.push(...storeEntriesAsCookieEntries(storeFilePath(name)) as unknown as CookieEntry[]);
        } catch {
          // unreadable named store: skip it this round; the error is visible
          // in the store owner's CLI, not silently fatal for the daemon
        }
      }
      storeCache = { at: now, entries };
    }
    return storeCache.entries;
  };
  const effectiveGather: CookieGatherer = extraStores.length === 0
    ? gather
    : async (target, spec) => {
        const base = await gather(target, spec);
        return { entries: [...base.entries, ...loadExtraStoreEntries()] };
      };
  // Sliding-window rate limiter, one bucket per token hash. In-memory by
  // design: it guards a single daemon process; restart resets it (and the
  // persistent budget in usage.json still applies).
  const rateBuckets = new Map<string, number[]>();

  const httpServer = createHttpServer((req, res) => {
    void handle(req, res).catch((err) => {
      // Same double-response guard as the inner catch: late failures after a
      // successful response must not crash the daemon.
      if (!res.headersSent) sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      writeLog(logger, "error", "handler_crash", { reqId: "unknown", route: req.url ?? "", detail: err instanceof Error ? err.message : String(err) });
    });
  });

  function authorize(hostname: string, reqToken: string, pathname = "/"): { ok: boolean; reason: string; name: string | null; fp: string; hash: string; entry: import("./policy.ts").TokenEntry | null } {
    const isAdmin = reqToken !== "" && timingSafeEqualStr(reqToken, token);
    const verdict = evaluate(policy, reqToken, isAdmin, hostname, pathname);
    const entry = isAdmin ? null : (policy.tokens.find((t) => t.tokenHash === hashToken(reqToken)) ?? null);
    return { ok: verdict.verdict === "allow", reason: verdict.reason, name: verdict.tokenName, fp: tokenFingerprint(reqToken), hash: hashToken(reqToken), entry };
  }

  /** Sliding-window check; charges the bucket only when allowed. */
  function rateLimitAllowed(tokenHash: string, limitPerMin: number | null | undefined): boolean {
    if (typeof limitPerMin !== "number" || limitPerMin <= 0) return true;
    const now = Date.now();
    const windowStart = now - 60_000;
    const bucket = (rateBuckets.get(tokenHash) ?? []).filter((t) => t > windowStart);
    if (bucket.length >= limitPerMin) {
      rateBuckets.set(tokenHash, bucket);
      return false;
    }
    bucket.push(now);
    rateBuckets.set(tokenHash, bucket);
    return true;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    const reqId = `req_${String(++reqCounter).padStart(5, "0")}`;
    let route = req.url ?? "";
    const finish = (status: number): void => {
      const durationMs = Date.now() - started;
      metrics.inc("requests_total");
      // status-class breakdown: 2xx ok, 4xx client-side (auth/policy/budget),
      // 5xx daemon/upstream trouble
      if (status < 400) metrics.inc("requests_ok_total");
      else if (status < 500) metrics.inc("requests_client_error_total");
      else metrics.inc("requests_upstream_error_total");
      writeLog(logger, "info", "request", {
        reqId, method: req.method, route, status, durationMs, inFlight,
      });
    };
    try {
      if (req.method === "GET" && (req.url === "/health" || req.url === "/health/")) {
        sendJson(res, 200, {
          ok: true,
          service: "read-cookies",
          version: 1,
          uptimeSec: metrics.uptimeSec,
          requestsServed: served,
          inFlight,
        });
        finish(200);
        return;
      }

      // Metrics: admin token only — counters expose operational shape (status
      // classes, denial categories) that a scoped token should not be able to
      // read; no hosts, no URLs, no token names.
      if (req.method === "GET" && (req.url === "/v1/metrics" || req.url === "/v1/metrics/" || req.url?.startsWith("/v1/metrics?"))) {
        const authMatchMetrics = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "");
        const metricsToken = authMatchMetrics?.[1] ?? "";
        if (metricsToken === "" || !timingSafeEqualStr(metricsToken, token)) {
          sendJson(res, 403, { error: "metrics require the admin token" });
          finish(403);
          return;
        }
        const wantsJson = req.url.includes("format=json");
        if (wantsJson) {
          sendJson(res, 200, metrics.snapshot());
        } else {
          res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
          res.end(metrics.renderPrometheus());
        }
        finish(200);
        return;
      }

      const authMatch = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "");
      const reqToken = authMatch?.[1] ?? "";
      const isAdmin = reqToken !== "" && timingSafeEqualStr(reqToken, token);
      const tokenFp = reqToken === "" ? "" : tokenFingerprint(reqToken);
      // Known credentials: admin token or a scoped token registered in policy.json.
      const knownToken = isAdmin || policy.tokens.some((t) => t.tokenHash === hashToken(reqToken));

      if (reqToken === "" || (!isAdmin && !knownToken)) {
        res.setHeader("www-authenticate", "Bearer");
        sendJson(res, 401, {
          error: "missing or invalid bearer token — agents: run `authorize request <name>`, then the user approves via `authorize approve <name> --days 30`; the credential lands in ~/.read-cookies/agents/<name>.token (READ_COOKIES_TOKEN_FILE)",
        });
        finish(401);
        return;
      }

      // ---- admin-only introspection surface: audit query / report / policy explain ----
      // Scoped tokens are excluded by design: audit rows and policy traces for
      // other tokens are exactly the cross-token visibility scope rules deny.
      if ((req.url === "/v1/audit/query" || req.url === "/v1/audit/query/" || req.url?.startsWith("/v1/audit/query?")) && req.method === "GET") {
        if (!isAdmin) {
          audit.write({ event: "policy_deny", tokenFp, detail: "scoped token attempted audit query" });
          sendJson(res, 403, { error: "audit query requires the admin token" });
          finish(403);
          return;
        }
        const params = new URL(req.url, "http://127.0.0.1").searchParams;
        const num = (k: string): number | undefined => {
          const v = params.get(k);
          if (v === null || v === "") return undefined;
          const n = Number(v);
          if (!Number.isFinite(n)) throw new Error(`--${k} must be a number`);
          return n;
        };
        let filter: AuditFilter;
        try {
          filter = {
            event: params.get("event") ?? undefined,
            host: params.get("host") ?? undefined,
            tokenName: params.get("tokenName") ?? undefined,
            since: params.get("since") ?? undefined,
            until: params.get("until") ?? undefined,
            method: params.get("method") ?? undefined,
            statusClass: params.get("statusClass") ?? undefined,
            statusMin: num("statusMin"),
            statusMax: num("statusMax"),
            redactionsMin: num("redactionsMin"),
            detailContains: params.get("detailContains") ?? undefined,
            limit: num("limit"),
          };
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          finish(400);
          return;
        }
        const events = audit.query(filter);
        sendJson(res, 200, { count: events.length, filter, events });
        finish(200);
        return;
      }

      if ((req.url === "/v1/audit/report" || req.url === "/v1/audit/report/" || req.url?.startsWith("/v1/audit/report?")) && req.method === "GET") {
        if (!isAdmin) {
          audit.write({ event: "policy_deny", tokenFp, detail: "scoped token attempted audit report" });
          sendJson(res, 403, { error: "audit report requires the admin token" });
          finish(403);
          return;
        }
        const params = new URL(req.url, "http://127.0.0.1").searchParams;
        const filter: AuditFilter = {
          host: params.get("host") ?? undefined,
          tokenName: params.get("tokenName") ?? undefined,
          since: params.get("since") ?? undefined,
          until: params.get("until") ?? undefined,
        };
        sendJson(res, 200, buildReport(audit, filter));
        finish(200);
        return;
      }

      if (req.method === "POST" && (req.url === "/v1/policy/explain" || req.url === "/v1/policy/explain/")) {
        if (!isAdmin) {
          audit.write({ event: "policy_deny", tokenFp, detail: "scoped token attempted policy explain" });
          sendJson(res, 403, { error: "policy explain requires the admin token" });
          finish(403);
          return;
        }
        const raw = await readBody(req);
        let parsed: { host?: string; path?: string; tokenName?: string; asAdmin?: boolean } = {};
        if (raw.trim() !== "") {
          try {
            parsed = JSON.parse(raw) as typeof parsed;
          } catch {
            sendJson(res, 400, { error: "body is not valid JSON" });
            finish(400);
            return;
          }
        }
        if (parsed.host === undefined || parsed.host === "") {
          sendJson(res, 400, { error: "body must include host" });
          finish(400);
          return;
        }
        const entry = parsed.tokenName !== undefined
          ? policy.tokens.find((t) => t.name === parsed.tokenName)
          : undefined;
        if (parsed.tokenName !== undefined && entry === undefined) {
          sendJson(res, 404, { error: `no token named "${parsed.tokenName}"` });
          finish(404);
          return;
        }
        const x = explainPolicy(policy, {
          token: entry === undefined ? "simulated-caller" : "",
          isAdmin: parsed.asAdmin === true,
          ...(entry === undefined ? {} : { asEntry: entry }),
        }, parsed.host, parsed.path ?? "/");
        sendJson(res, 200, x);
        finish(200);
        return;
      }

      if (req.method === "POST" && (req.url === "/v1/request" || req.url === "/v1/request/")) {
        const raw = await readBody(req);
        let spec: ProxyRequestSpec;
        try {
          spec = JSON.parse(raw) as ProxyRequestSpec;
        } catch {
          sendJson(res, 400, { error: "body is not valid JSON" });
          finish(400);
          return;
        }
        if (typeof spec.url !== "string" || spec.url === "") {
          sendJson(res, 400, { error: "missing required field: url" });
          finish(400);
          return;
        }
        let hostname = "";
        try {
          hostname = new URL(spec.url).hostname;
        } catch {
          sendJson(res, 400, { error: `invalid url: ${spec.url}` });
          finish(400);
          return;
        }
        const verdict = authorize(hostname, reqToken);
        if (!verdict.ok) {
          metrics.inc("policy_denied_total");
          audit.write({ event: "policy_deny", tokenFp, tokenName: verdict.name, url: spec.url, method: spec.method ?? "GET", detail: verdict.reason, reqId });
          const expired = verdict.reason.includes("expired");
          sendJson(res, 403, {
            error: `policy denied: ${verdict.reason}`,
            ...(expired && verdict.name !== null ? { hint: `credential expired — re-authorization required: authorize approve ${verdict.name} --days 30` } : {}),
          });
          finish(403);
          return;
        }
        if (isAdmin && policy.adminCanProxy === false) {
          metrics.inc("policy_denied_total");
          audit.write({ event: "policy_deny", tokenFp, url: spec.url, method: spec.method ?? "GET", detail: "admin proxy disabled (adminCanProxy=false)", reqId });
          sendJson(res, 403, { error: "the admin token is management-only (adminCanProxy=false) — mint a scoped token with `policy token add`" });
          finish(403);
          return;
        }
        if (policy.scrubRequired === true && spec.scrubSecrets === false) {
          metrics.inc("policy_denied_total");
          audit.write({ event: "policy_deny", tokenFp, tokenName: verdict.name, url: spec.url, method: spec.method ?? "GET", detail: "scrubRequired=true: response scrubbing is mandatory (scrub=off refused)", reqId });
          sendJson(res, 403, { error: SCRUB_REQUIRED_MESSAGE });
          finish(403);
          return;
        }
        if (!rateLimitAllowed(verdict.hash, verdict.entry?.rateLimitPerMin)) {
          metrics.inc("rate_limited_total");
          audit.write({ event: "rate_limited", tokenFp, tokenName: verdict.name, url: spec.url, method: spec.method ?? "GET", detail: `limit ${verdict.entry?.rateLimitPerMin}/min`, reqId });
          sendJson(res, 429, { error: `rate limit exceeded for token "${verdict.name}" (${verdict.entry?.rateLimitPerMin}/min)` });
          finish(429);
          return;
        }
        const charged = chargeUsage(verdict.hash, verdict.entry?.maxRequests);
        if (!charged.allowed) {
          metrics.inc("budget_exhausted_total");
          audit.write({ event: "budget_exhausted", tokenFp, tokenName: verdict.name, url: spec.url, method: spec.method ?? "GET", detail: `maxRequests=${verdict.entry?.maxRequests}`, reqId });
          sendJson(res, 403, { error: `token "${verdict.name}" exhausted its request budget (maxRequests=${verdict.entry?.maxRequests})` });
          finish(403);
          return;
        }
        if (inFlight >= maxConcurrent) {
          metrics.inc("busy_total");
          sendJson(res, 503, { error: `busy: ${inFlight} requests in flight (limit ${maxConcurrent})` });
          finish(503);
          return;
        }
        inFlight += 1;
        try {
          const controlledGather = withCookieControls(effectiveGather, policy, verdict.entry);
          const result = await executeProxiedRequest(spec, controlledGather, null, { redactAll: options.redactAllResponses === true });
          served += 1;
          metrics.observeLatency(Date.now() - started);
          metrics.inc("cookies_injected_total", result.cookiesInjected.reduce((n, s2) => n + s2.count, 0));
          metrics.inc("set_cookies_dropped_total", result.setCookieCount);
          if (result.redactedOccurrences > 0) metrics.inc("redactions_total", result.redactedOccurrences);
          if (spec.scrubSecrets === false) metrics.inc("scrub_disabled_total");
          auditRequest(audit, {
            tokenFp, tokenName: verdict.name, url: spec.url, method: spec.method ?? "GET",
            status: result.status, cookieCount: result.cookiesInjected.reduce((n, s) => n + s.count, 0),
            setCookieCount: result.setCookieCount, elapsedMs: result.elapsedMs,
            redactions: result.redactedOccurrences,
            detail: spec.scrubSecrets === false ? "scrub=off" : undefined,
            reqId,
          });
          sendJson(res, 200, result);
          finish(200);
        } catch (err) {
          served += 1;
          if (err instanceof CookieCapError) {
            metrics.inc("policy_denied_total");
            audit.write({ event: "policy_deny", tokenFp, tokenName: verdict.name, url: spec.url, method: spec.method ?? "GET", detail: `cookie_cap allowed=${err.allowed} candidates=${err.candidates}`, reqId });
            sendJson(res, 403, { error: `policy denied: this request would inject ${err.candidates} cookies but token "${verdict.name ?? ""}" allows ${err.allowed} (maxCookies)` });
            finish(403);
          } else {
            sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
            finish(502);
          }
        } finally {
          inFlight -= 1;
        }
        return;
      }

      if (req.method === "POST" && (req.url === "/v1/cookies/count" || req.url === "/v1/cookies/count/")) {
        const raw = await readBody(req);
        let parsed: { browser?: string; domain?: string } = {};
        if (raw.trim() !== "") {
          try {
            parsed = JSON.parse(raw) as { browser?: string; domain?: string };
          } catch {
            sendJson(res, 400, { error: "body is not valid JSON" });
            finish(400);
            return;
          }
        }
        // Scoped tokens must name a domain so their scope can be enforced.
        if (!isAdmin && parsed.domain === undefined) {
          audit.write({ event: "policy_deny", tokenFp, detail: "scoped token used count without a domain" });
          sendJson(res, 403, { error: "scoped tokens must provide a domain filter on /v1/cookies/count" });
          finish(403);
          return;
        }
        let verdictName: string | null = null;
        if (parsed.domain !== undefined) {
          const verdict = authorize(parsed.domain, reqToken);
          verdictName = verdict.name;
          if (!verdict.ok) {
            audit.write({ event: "policy_deny", tokenFp, host: parsed.domain, detail: verdict.reason });
            sendJson(res, 403, { error: `policy denied: ${verdict.reason}` });
            finish(403);
            return;
          }
        }
        const result = await countCookies(parsed.browser, parsed.domain, { audit, tokenFp, tokenName: verdictName });
        sendJson(res, 200, result);
        finish(200);
        return;
      }

      if (req.method === "POST" && (req.url === "/v1/check" || req.url === "/v1/check/")) {
        const raw = await readBody(req);
        let body: { url?: string; browser?: string; profiles?: string[]; expectStatus?: number; indicators?: string[]; notIndicators?: string[]; followRedirects?: boolean };
        try {
          body = JSON.parse(raw) as typeof body;
        } catch {
          sendJson(res, 400, { error: "body is not valid JSON" });
          finish(400);
          return;
        }
        if (typeof body.url !== "string" || body.url === "") {
          sendJson(res, 400, { error: "missing required field: url" });
          finish(400);
          return;
        }
        let hostname = "";
        try {
          hostname = new URL(body.url).hostname;
        } catch {
          sendJson(res, 400, { error: `invalid url: ${body.url}` });
          finish(400);
          return;
        }
        const verdict = authorize(hostname, reqToken, new URL(body.url).pathname);
        if (!verdict.ok) {
          audit.write({ event: "policy_deny", tokenFp, tokenName: verdict.name, url: body.url, detail: verdict.reason });
          const expired = verdict.reason.includes("expired");
          sendJson(res, 403, {
            error: `policy denied: ${verdict.reason}`,
            ...(expired && verdict.name !== null ? { hint: `credential expired — re-authorization required: authorize approve ${verdict.name} --days 30` } : {}),
          });
          finish(403);
          return;
        }
        if (isAdmin && policy.adminCanProxy === false) {
          audit.write({ event: "policy_deny", tokenFp, url: body.url, detail: "admin proxy disabled (adminCanProxy=false)" });
          sendJson(res, 403, { error: "the admin token is management-only (adminCanProxy=false) — mint a scoped token with `policy token add`" });
          finish(403);
          return;
        }
        const rules: CheckRules = {
          expectStatus: body.expectStatus,
          indicators: body.indicators,
          notIndicators: body.notIndicators,
        };
        // Check results are facts for the caller; response bodies are redacted
        // because a login endpoint's body may itself contain fresh tokens.
        try {
          const controlledGather = withCookieControls(gather, policy, verdict.entry);
          const response = await executeProxiedRequest({
            url: body.url,
            browser: body.browser ?? "all",
            profiles: body.profiles,
            followRedirects: body.followRedirects ?? true,
            redactResponse: true,
          }, controlledGather, null, { redactAll: true });
          const result = evaluateCheck(response, rules);
          auditRequest(audit, {
            tokenFp, tokenName: verdict.name, url: body.url, method: "CHECK",
            status: response.status, cookieCount: response.cookiesInjected.reduce((n, s) => n + s.count, 0),
            setCookieCount: response.setCookieCount, elapsedMs: response.elapsedMs,
            redactions: response.redactedOccurrences, event: "check",
          });
          sendJson(res, 200, result);
          finish(200);
          return;
        } catch (err) {
          if (err instanceof CookieCapError) {
            audit.write({ event: "policy_deny", tokenFp, tokenName: verdict.name, url: body.url, detail: `cookie_cap allowed=${err.allowed} candidates=${err.candidates}` });
            sendJson(res, 403, { error: `policy denied: this check would inject ${err.candidates} cookies but token "${verdict.name ?? ""}" allows ${err.allowed} (maxCookies)` });
            finish(403);
            return;
          }
          throw err;
        }
      }

      sendJson(res, 404, { error: `unknown route ${req.method} ${req.url}` });
      finish(404);
    } catch (err) {
      // The request may already have been answered (e.g. an audit/latency hook
      // failed after sendJson); never double-respond.
      if (!res.headersSent) sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      writeLog(logger, "error", "handler_error", { reqId, route, detail: err instanceof Error ? err.message : String(err) });
    }
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(requestedPort, host, () => resolve());
  });
  const address = httpServer.address();
  const port = typeof address === "object" && address !== null ? address.port : requestedPort;
  if (typeof address === "object" && address !== null) {
    // belt and braces: whatever the OS actually bound must be loopback
    if (address.address !== "127.0.0.1" && address.address !== "::1") {
      httpServer.close();
      throw new Error(`bound address ${address.address} is not loopback — refusing to serve`);
    }
  }
  if (options.token === undefined) {
    statSync(tokenFile); // sanity: token file must exist
  }

  return {
    port,
    host,
    tokenFile,
    token,
    policy,
    audit,
    close: () =>
      new Promise<void>((resolve, reject) => {
        stopPolicyWatch();
        httpServer.closeAllConnections();
        httpServer.close((err) => (err === undefined ? resolve() : reject(err)));
      }),
    stats: () => ({
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      requestsServed: served,
      inFlight,
    }),
    metrics,
  };
}
