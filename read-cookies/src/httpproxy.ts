/**
 * Cookie-scoped HTTP proxy: the agent hands us request parameters, we gather
 * the matching cookies from local browsers, inject them, perform the request,
 * and return ONLY the response. Cookie values never enter the response.
 *
 * Security properties:
 * - Injection is host-scoped: a cookie is only attached when the request URL's
 *   host suffix-matches the cookie's domain (and secure cookies never go to
 *   plain http). This is enforced here, after the gatherer returns, so even a
 *   misconfigured gatherer cannot leak cookies cross-domain.
 * - Responses are scrubbed: Set-Cookie headers are dropped (counted only).
 * - On redirect hops cookies are re-scoped per hop; on cross-origin hops the
 *   agent-supplied Authorization header is dropped (browser semantics).
 */
import type { CookieEntry, ExtractOptions } from "./types.ts";
import { findBrowser, BROWSERS } from "./browsers.ts";
import { extractChromiumCookies } from "./chromium.ts";
import { extractFirefoxCookies } from "./firefox.ts";
import { extractSafariCookies } from "./safari.ts";

import { getSafeStorageSecret } from "./keychain.ts";
import type { SecretGetter } from "./chromium.ts";
import { SecretScrubber } from "./redact.ts";

export interface ProxyRequestSpec {
  url: string;
  /** any HTTP verb, including WebDAV (PROPFIND/MKCOL/...); case-insensitive */
  method?: string;
  /** extra request headers as a plain object (see headersList for multi-value) */
  headers?: Record<string, string>;
  /** extra request headers as ordered [name, value] pairs — the faithful representation; duplicates preserved */
  headersList?: [string, string][];
  /** query parameters appended to the URL (URL-encoded; merged after any query already in `url`) */
  params?: Record<string, string | number | boolean> | [string, string][];
  /** text request body (JSON string, form payload, XML, GraphQL, ...) */
  body?: string | null;
  /** binary request body (file uploads, protobuf, gzip pre-encoded, ...) as base64; wins over `body` when both set */
  bodyBase64?: string | null;
  /** browser key or "all" (default: all) */
  browser?: string;
  /** profiles filter */
  profiles?: string[];
  includeExpired?: boolean;
  /** default false — return 3xx to the caller instead of following */
  followRedirects?: boolean;
  maxRedirects?: number;
  timeoutMs?: number;
  /** write the raw response body to this file instead of inlining it */
  saveTo?: string;
  /** inject a credential from a non-cookie source as an authorization header */
  auth?: {
    source: "local-storage";
    /** origin whose localStorage holds the credential, e.g. "https://example.com" */
    origin: string;
    /** localStorage key name */
    key: string;
    /** authorization scheme prefix, default "Bearer" */
    scheme?: string;
    /** browser whose local storage to read (default: all) */
    browser?: string;
  };
  /** mask sensitive JSON values in the response body (key-name based) */
  redactResponse?: boolean;
  /**
   * Credential echo-scrubbing for THIS request (default true). The caller owns
   * the flow: set false when the response must be byte-faithful (the target
   * legitimately echoes the values, or the body must not be modified). Every
   * opt-out is recorded in the audit log; domain-scoped injection always
   * applies regardless.
   */
  scrubSecrets?: boolean;
  /**
   * Also scrub credential-SHAPED values the tool never injected (currently:
   * compact-JWS/JWT). Off by default — shape matching can rarely hit values
   * that are not credentials; the caller decides.
   */
  detectSecretPatterns?: boolean;
  /**
   * Retry count for network-level failures on idempotent methods
   * (GET/HEAD/OPTIONS). Default 0 — no behavior change unless requested.
   * HTTP error statuses are never retried; only transport errors.
   */
  retries?: number;
}

export interface CookieSourceMeta {
  browser: string;
  profile: string;
  host: string;
  /** number of cookies attached from this source (names/values NOT included) */
  count: number;
}

export interface ProxyResponse {
  url: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** how many Set-Cookie headers the upstream sent (values dropped) */
  setCookieCount: number;
  contentType: string | null;
  /** utf8 body when textual, null otherwise */
  body: string | null;
  /** base64 body for small binary responses, null otherwise */
  bodyBase64: string | null;
  bytes: number;
  cookiesInjected: CookieSourceMeta[];
  redirectChain: { status: number; location: string }[];
  truncated: boolean;
  elapsedMs: number;
  /** literal occurrences of injected credentials scrubbed from body/headers/redirects */
  redactedOccurrences: number;
  /** what went to disk when saveTo was used (the agent can read it back) */
  saved?: string;
}

/** Result of gathering cookies for one request hop. Values never leave here except inside the header. */
export interface GatheredCookies {
  /** candidate cookies (may be unfiltered — executeProxiedRequest re-scopes) */
  entries: CookieEntry[];
}

export type CookieGatherer = (targetUrl: URL, spec: ProxyRequestSpec) => Promise<GatheredCookies>;

/** Reads a non-cookie credential (e.g. a localStorage token) for auth injection. */
export type CredentialInjector = (auth: NonNullable<ProxyRequestSpec["auth"]>, targetUrl: URL) => Promise<string | null>;

const TEXTUAL_CONTENT = /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|yaml|toml|csv|graphql))/i;
const MAX_INLINE_BINARY = 1 << 20; // 1 MiB


/** Cache keychain secrets across requests so a long-running server only prompts once per browser. */
const secretCache = new Map<string, Promise<Buffer>>();

export function cachedSecretGetter(): SecretGetter {
  return (account: string, service: string): Promise<Buffer> => {
    const cacheKey = `${account}\u0000${service}`;
    let secret = secretCache.get(cacheKey);
    if (secret === undefined) {
      secret = getSafeStorageSecret(account, service);
      secretCache.set(cacheKey, secret);
      secret.catch(() => secretCache.delete(cacheKey)); // allow retry after transient failure
    }
    return secret;
  };
}

/**
 * RFC 6265 section 5.1.4 path-match. A cookie set with path "/app" must not
 * be sent to "/application" — only exact match, or prefix followed by "/" or
 * the cookie path itself ending in "/".
 */
export function pathMatch(cookiePath: string, requestPath: string): boolean {
  const cp = cookiePath || "/";
  const rp = requestPath || "/";
  if (cp === rp) return true;
  if (rp.startsWith(cp)) {
    return cp.endsWith("/") || rp[cp.length] === "/";
  }
  return false;
}

/**
 * RFC 6265 scope check. A leading dot marks a domain cookie (matches the
 * domain and its subdomains); a host-only cookie matches exactly. Secure
 * cookies never travel over plain http. Deliberately stricter than
 * matchHost() — injection must not leak host-only cookies to subdomains.
 */
export function shouldInject(entry: CookieEntry, target: URL): boolean {
  if (entry.secure && target.protocol !== "https:") return false;
  if (!pathMatch(entry.path || "/", target.pathname)) return false;
  const host = target.hostname.toLowerCase();
  if (entry.host.startsWith(".")) {
    const domain = entry.host.slice(1).toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  }
  return host === entry.host.toLowerCase();
}

/** Serialize entries into a Cookie header; longer paths first per RFC 6265. */
export function buildCookieHeader(entries: CookieEntry[]): string {
  const sorted = [...entries].sort((a, b) => b.path.length - a.path.length);
  return sorted.map((c) => `${c.name}=${c.value}`).join("; ");
}

/** Group entries per source for metadata reporting (no names/values). */
export function summarizeSources(entries: CookieEntry[]): CookieSourceMeta[] {
  const bySource = new Map<string, CookieSourceMeta>();
  for (const e of entries) {
    const key = `${e.browser}\u0000${e.profile}\u0000${e.host}`;
    const existing = bySource.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      bySource.set(key, { browser: e.browser, profile: e.profile, host: e.host, count: 1 });
    }
  }
  return [...bySource.values()];
}

/** Real gatherer: pulls cookies from the selected local browsers, scoped to the target host. */
export const browserCookieGatherer: CookieGatherer = async (target, spec): Promise<GatheredCookies> => {
  const options: ExtractOptions = {
    domains: [target.hostname],
    names: [],
    profiles: spec.profiles ?? [],
    includeExpired: spec.includeExpired ?? false,
    limit: 0,
    redact: false,
  };
  const keys = spec.browser && spec.browser !== "all" ? [spec.browser] : BROWSERS.map((b) => b.key);
  const entries: CookieEntry[] = [];
  for (const key of keys) {
    const b = findBrowser(key);
    if (b === undefined) continue;
    const result =
      b.kind === "chromium"
        ? await extractChromiumCookies(b, options, cachedSecretGetter())
        : b.kind === "firefox"
          ? extractFirefoxCookies(b, options)
          : extractSafariCookies(b, options);
    entries.push(...result.cookies);
  }
  const scoped = entries.filter((e) => shouldInject(e, target));
  return { entries: scoped };
};

function isTextual(contentType: string | null): boolean {
  if (contentType === null) return true; // empty bodies are usually textual/no-body
  return TEXTUAL_CONTENT.test(contentType);
}

const CHARSET_RE = /charset\s*=\s*"?([\w-]+)"?/i;

/**
 * Decode a textual body honoring the declared charset (e.g. gbk, shift_jis),
 * falling back to utf-8 for missing or unknown labels. Replacement characters
 * (fatal:false) are preferred over throwing — a decodable-but-imperfect body
 * beats a failed request.
 */
export function decodeBody(bytes: Uint8Array, contentType: string | null): string {
  const match = contentType !== null ? CHARSET_RE.exec(contentType) : null;
  const label = match?.[1];
  if (label !== undefined) {
    try {
      return new TextDecoder(label.toLowerCase(), { fatal: false }).decode(bytes);
    } catch {
      // unknown encoding label — fall through to utf-8
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/**
 * Response headers must describe the DECODED body we hand to the caller:
 * undici's fetch transparently decompresses gzip/br/deflate but keeps the
 * upstream `content-encoding` header, and its `content-length` refers to the
 * compressed size — both would mislead, so they are dropped (`bytes` is
 * authoritative). Set-Cookie is dropped entirely and counted.
 */
export function scrubResponseHeaders(headers: Headers): { record: Record<string, string>; setCookieCount: number } {
  const record: Record<string, string> = {};
  headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower === "set-cookie" || lower === "content-encoding" || lower === "content-length") return;
    record[name] = value;
  });
  return { record, setCookieCount: headers.getSetCookie().length };
}

/**
 * Strip Set-Cookie-style credentials and connection-level headers the agent
 * supplied; drop authorization on cross-origin hops. Returns ordered pairs so
 * duplicate headers survive. `host` and `content-length` are always removed —
 * fetch derives both from the URL and body; a stale agent value would corrupt
 * the request framing.
 */
export function headersForHop(spec: ProxyRequestSpec, hopUrl: URL, prevUrl: URL | null): [string, string][] {
  const out: [string, string][] = [];
  const push = (name: string, value: string): void => {
    const lower = name.toLowerCase();
    if (lower === "cookie" || lower === "cookie2") return; // cookies are ours
    if (lower === "host" || lower === "content-length") return; // derived by fetch
    if (lower === "authorization" && prevUrl !== null && hopUrl.origin !== prevUrl.origin) return; // browser semantics: credentials stop at trust boundary
    validateHeaderValue(name, value);
    out.push([name, value]);
  };
  for (const [name, value] of Object.entries(spec.headers ?? {})) push(name, value);
  for (const pair of spec.headersList ?? []) {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new Error("headersList entries must be [name, value] pairs");
    }
    push(String(pair[0]), String(pair[1]));
  }
  return out;
}

/**
 * Header values travel inside the daemon process and out to the wire; a CR/LF
 * in a value would smuggle extra headers or a whole second request (request
 * splitting). undici happens to reject these too, but the tool must fail with
 * a precise error before any byte is sent.
 */
export function validateHeaderValue(name: string, value: string): void {
  if (/[\r\n\u0000]/.test(value) || /[\r\n\u0000]/.test(name)) {
    throw new Error(`invalid characters in header "${name}": CR/LF/NUL are not allowed (header injection?)`);
  }
  if (name.trim() === "") {
    throw new Error("header name must not be empty");
  }
}

/** Normalize `params` to ordered pairs and append to the URL's query string. */
export function applyParams(url: URL, params: ProxyRequestSpec["params"]): void {
  if (params === undefined) return;
  const pairs: [string, string][] = Array.isArray(params)
    ? params.map(([k, v]) => [String(k), String(v)])
    : Object.entries(params).map(([k, v]) => [k, String(v)]);
  for (const [name, value] of pairs) {
    url.searchParams.append(name, value);
  }
}

/** Resolve the request body: binary (base64) wins over text; GET/HEAD never carry one. */
export function resolveRequestBody(method: string, spec: ProxyRequestSpec): Uint8Array | string | undefined {
  if (method === "GET" || method === "HEAD") return undefined;
  if (spec.bodyBase64 !== undefined && spec.bodyBase64 !== null) {
    const normalized = spec.bodyBase64.replace(/\s+/g, "");
    // Standard and base64url alphabets; Node's decoder is lenient and would
    // silently skip garbage, so validate the shape first.
    if (!/^[A-Za-z0-9+/\-_]*={0,2}$/.test(normalized)) {
      throw new Error("bodyBase64 is not valid base64");
    }
    return Buffer.from(normalized, "base64");
  }
  if (spec.body !== undefined && spec.body !== null) return spec.body;
  return undefined;
}

/** 301/302/303 switch POST/PUT/DELETE to GET and drop the body (browser behavior). */
export function methodForRedirect(status: number, method: string): { method: string; keepBody: boolean } {
  if (status === 307 || status === 308) return { method, keepBody: true };
  if (status === 303 || ((status === 301 || status === 302) && method !== "GET" && method !== "HEAD")) {
    return { method: "GET", keepBody: false };
  }
  return { method, keepBody: method !== "GET" && method !== "HEAD" };
}

/**
 * A redirect from an https URL to an http URL would replay the injected
 * credentials (and possibly the agent's authorization header) in cleartext.
 * Browsers block this; so does the proxy — unconditionally, with a precise
 * error the agent can act on.
 */
export function isProtocolDowngrade(prev: URL, next: URL): boolean {
  return prev.protocol === "https:" && next.protocol === "http:";
}

/** String-typed convenience wrapper; malformed URLs count as no-downgrade. */
export function isProtocolDowngradeSafe(prevUrl: string, nextUrl: string): boolean {
  try {
    return isProtocolDowngrade(new URL(prevUrl), new URL(nextUrl));
  } catch {
    return false;
  }
}

const SENSITIVE_KEY = /(pass(word)?|secret|token|authorization|api[-_]?key|session|jwt|credential|private[-_]?key)/i;
const REDACTED = "[redacted]";

/** Deep-mask values of sensitive-named keys inside a JSON document. */
export function redactSensitiveValues(bodyText: string, contentType: string | null): string {
  if (contentType !== null && !/json/i.test(contentType)) return bodyText;
  try {
    const parsed = JSON.parse(bodyText);
    return JSON.stringify(redactDeep(parsed));
  } catch {
    return bodyText; // not valid JSON — leave untouched rather than corrupt data
  }
}

function redactDeep(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(redactDeep);
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = SENSITIVE_KEY.test(k) && (typeof v === "string" || typeof v === "number") ? REDACTED : redactDeep(v);
    }
    return out;
  }
  return node;
}

export async function executeProxiedRequest(
  spec: ProxyRequestSpec,
  gather: CookieGatherer = browserCookieGatherer,
  injectCredential: CredentialInjector | null = null,
  options: { redactAll?: boolean } = {},
): Promise<ProxyResponse> {
  const started = Date.now();
  const maxRedirects = spec.maxRedirects ?? 5;
  const timeoutMs = spec.timeoutMs ?? 30_000;
  const method = (spec.method ?? "GET").toUpperCase();

  let currentUrl: URL;
  try {
    currentUrl = new URL(spec.url);
  } catch {
    throw new Error(`invalid URL: ${spec.url}`);
  }
  if (currentUrl.protocol !== "http:" && currentUrl.protocol !== "https:") {
    throw new Error(`unsupported protocol: ${currentUrl.protocol} (http/https only)`);
  }
  // Query params belong to the caller's URL only — redirect targets are used verbatim.
  applyParams(currentUrl, spec.params);

  const redirectChain: ProxyResponse["redirectChain"] = [];
  let sources: CookieSourceMeta[] = [];
  let prevUrl: URL | null = null;
  let currentMethod = method;
  let currentBody: Uint8Array | string | undefined = resolveRequestBody(method, spec);
  // Every injected value is registered here; the response is scrubbed against
  // them before it reaches the agent (see src/redact.ts).
  const scrubber = new SecretScrubber();

  for (let hop = 0; ; hop++) {
    if (hop > maxRedirects) {
      throw new Error(`too many redirects (limit ${maxRedirects})`);
    }
    // Re-scope cookies every hop — defense in depth: the gatherer's candidates
    // are re-filtered against THIS hop's URL, so cookies can never cross domains
    // even if the gatherer misbehaves.
    const candidates = (await gather(currentUrl, spec)).entries;
    const scoped = candidates.filter((e) => shouldInject(e, currentUrl));
    const header = buildCookieHeader(scoped);
    sources = summarizeSources(scoped);
    for (const e of scoped) scrubber.add(e.value, "cookie");
    const hopHeaders = headersForHop(spec, currentUrl, prevUrl);
    if (header !== "") {
      hopHeaders.push(["cookie", header]);
    }
    if (spec.auth && injectCredential !== null && !hopHeaders.some(([n]) => n.toLowerCase() === "authorization")) {
      const value = await injectCredential(spec.auth, currentUrl);
      if (value !== null && value !== "") {
        hopHeaders.push(["authorization", `${spec.auth.scheme ?? "Bearer"} ${value}`]);
        scrubber.add(value, "credential");
      }
    }

    const fetchWithRetries = async (): Promise<Response> => {
      const maxAttempts = 1 + Math.max(0, Math.min(5, spec.retries ?? 0));
      const idempotent = currentMethod === "GET" || currentMethod === "HEAD" || currentMethod === "OPTIONS";
      let lastError: unknown;
      for (let attempt = 0; attempt < (idempotent ? maxAttempts : 1); attempt++) {
        if (attempt > 0) {
          await new Promise((r) => setTimeout(r, 200 * attempt));
        }
        try {
          return await fetch(currentUrl, {
            method: currentMethod,
            headers: hopHeaders,
            body: currentMethod === "GET" || currentMethod === "HEAD" || currentBody === undefined ? undefined : currentBody,
            redirect: "manual",
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (err) {
          lastError = err;
          // AbortSignal.timeout fires as TimeoutError too — transport-level
          // failures are what retries are for; HTTP error statuses never retry.
        }
      }
      throw lastError;
    };
    const response = await fetchWithRetries();

    const isRedirect = response.status >= 300 && response.status < 400;
    const location = response.headers.get("location");
    if (isRedirect && location !== null) {
      const next = new URL(location, currentUrl);
      if (isProtocolDowngrade(currentUrl, next)) {
        throw new Error(`insecure redirect blocked: ${currentUrl.protocol}//${currentUrl.host} -> ${next.protocol}//${next.host} would replay credentials over cleartext http`);
      }
    }
    if (!spec.followRedirects || !isRedirect || location === null) {
      const { record, setCookieCount } = scrubResponseHeaders(response.headers);
      const contentType = response.headers.get("content-type");
      const raw = Buffer.from(await response.arrayBuffer());
      if (spec.saveTo !== undefined) {
        const { writeFileSync } = await import("node:fs");
        // Disk is a disclosure surface too: the agent can read the file back,
        // so the same echo-scrubbing that guards stdout applies here. The
        // file holds the SCRUBBED response (text bodies decoded then scrubbed,
        // binary base64-decoded then scrubbed); only an explicit
        // scrubSecrets:false (audited upstream as scrub=off) writes raw bytes.
        let savedBytes = raw;
        let saveHits = 0;
        if (spec.scrubSecrets !== false) {
          if (isTextual(contentType)) {
            const text = decodeBody(raw, contentType);
            const scrubbed = scrubber.scrubText(text);
            savedBytes = Buffer.from(scrubbed.text, "utf8");
            saveHits = scrubbed.hits;
          } else {
            const encoded = raw.toString("base64");
            const scrubbed = scrubber.scrubBase64(encoded);
            savedBytes = Buffer.from(scrubbed.text, "base64");
            saveHits = scrubbed.hits;
          }
        }
        writeFileSync(spec.saveTo, savedBytes);
        // The URL is scrubbed like every other surface, unless the caller
        // disabled scrubbing for this request.
        const safeUrlSave = spec.scrubSecrets !== false
          ? scrubber.scrubText(currentUrl.toString())
          : { text: currentUrl.toString(), hits: 0 };
        // Response headers can reflect the request too (a debug header echoing
        // the Cookie/Authorization value) — same treatment as the stdout path.
        let safeRecord = record;
        let headerHits = 0;
        if (spec.scrubSecrets !== false) {
          safeRecord = {};
          for (const [name, value] of Object.entries(record)) {
            const scrubbed = scrubber.scrubText(value);
            safeRecord[name] = scrubbed.text;
            headerHits += scrubbed.hits;
          }
        }
        return {
          url: safeUrlSave.text,
          status: response.status,
          statusText: response.statusText,
          headers: safeRecord,
          setCookieCount,
          contentType,
          body: null,
          bodyBase64: null,
          bytes: raw.length,
          cookiesInjected: sources,
          redirectChain,
          truncated: false,
          elapsedMs: Date.now() - started,
          redactedOccurrences: saveHits + headerHits + safeUrlSave.hits,
          saved: spec.scrubSecrets !== false
            ? `scrubbed (${saveHits} value occurrence(s) replaced)`
            : "raw (scrub disabled)",
        };
      }
      const textual = isTextual(contentType);
      const truncated = raw.length > MAX_INLINE_BINARY;
      const inline = truncated ? raw.subarray(0, MAX_INLINE_BINARY) : raw;
      let bodyText = textual ? decodeBody(inline, contentType) : null;
      if (bodyText !== null && (spec.redactResponse === true || options.redactAll === true)) {
        bodyText = redactSensitiveValues(bodyText, contentType);
      }
      // Credential echo-scrubbing is on unless the caller opted out for this
      // request via scrubSecrets:false (audited upstream): any target can
      // reflect what we sent it — echo endpoints, debug pages, redirect
      // Locations — and by default the agent never sees those values.
      let redactedOccurrences = 0;
      let safeHeaders = record;
      let safeChain = redirectChain;
      let bodyBase64: string | null = !textual && raw.length <= MAX_INLINE_BINARY ? raw.toString("base64") : null;
      let responseUrl = currentUrl.toString();
      if (spec.scrubSecrets !== false) {
        if (bodyText !== null) {
          const scrubbed = scrubber.scrubText(bodyText);
          bodyText = scrubbed.text;
          redactedOccurrences += scrubbed.hits;
        }
        safeHeaders = {};
        for (const [name, value] of Object.entries(record)) {
          const scrubbed = scrubber.scrubText(value);
          safeHeaders[name] = scrubbed.text;
          redactedOccurrences += scrubbed.hits;
        }
        safeChain = redirectChain.map((hop) => {
          const scrubbed = scrubber.scrubText(hop.location);
          redactedOccurrences += scrubbed.hits;
          return { status: hop.status, location: scrubbed.text };
        });
        if (bodyBase64 !== null) {
          const scrubbed = scrubber.scrubBase64(bodyBase64);
          bodyBase64 = scrubbed.text;
          redactedOccurrences += scrubbed.hits;
        }
        // A redirect Location can echo injected values into the query string,
        // which ends up in the reported url — scrub it like any other surface.
        const scrubbedUrl = scrubber.scrubText(currentUrl.toString());
        responseUrl = scrubbedUrl.text;
        redactedOccurrences += scrubbedUrl.hits;
        if (spec.detectSecretPatterns === true) {
          // Shape-based pass for credentials the tool never injected (JWTs the
          // site returns, echoed bearer tokens). Caller opted in; the exact
          // injected-value pass above remains the primary mechanism.
          if (bodyText !== null) {
            const patternHits = scrubber.scrubPatterns(bodyText);
            bodyText = patternHits.text;
            redactedOccurrences += patternHits.hits;
          }
          for (const [name, value] of Object.entries(safeHeaders)) {
            const patternHits = scrubber.scrubPatterns(value);
            safeHeaders[name] = patternHits.text;
            redactedOccurrences += patternHits.hits;
          }
        }
      }
      return {
        url: responseUrl,
        status: response.status,
        statusText: response.statusText,
        headers: safeHeaders,
        setCookieCount,
        contentType,
        body: bodyText,
        bodyBase64,
        bytes: raw.length,
        cookiesInjected: sources,
        redirectChain: safeChain,
        truncated,
        elapsedMs: Date.now() - started,
        redactedOccurrences,
      };
    }

    const scrubbed = scrubResponseHeaders(response.headers);
    void scrubbed;
    redirectChain.push({ status: response.status, location });
    const next = new URL(location, currentUrl);
    const { method: nextMethod, keepBody } = methodForRedirect(response.status, currentMethod);
    prevUrl = currentUrl;
    currentUrl = next;
    currentMethod = nextMethod;
    currentBody = keepBody ? currentBody : undefined;
  }
}
