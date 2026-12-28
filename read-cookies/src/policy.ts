/**
 * Domain policy engine: decides whether a caller (token) may use a domain.
 *
 * Layers, evaluated in order — first verdict wins:
 *   1. explicit "deny" pattern matching the host          → DENY
 *   2. token scope: if the caller token is a scoped token, the host must
 *      match one of its patterns                          → else DENY
 *   3. explicit "allow" pattern matching the host         → ALLOW
 *   4. the policy default ("allow" | "deny")              → ALLOW/DENY
 *
 * Patterns are site-level: "github.com" covers "github.com" and every
 * subdomain; a leading "*." is accepted as the explicit form of the same.
 * (This is intentionally broader than RFC 6265 cookie scope — policy governs
 * which SITES the tool may touch; actual cookie injection still follows
 * strict per-cookie RFC rules.)
 *
 * Policy file: ~/.read-cookies/policy.json (human-editable, versioned).
 * Missing file == { default: "allow", no patterns, no scoped tokens }.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { workspaceLayout, workspaceRoot } from "./workspace.ts";

export const DEFAULT_POLICY_DIR = join(homedir(), ".read-cookies");
export const DEFAULT_POLICY_FILE = workspaceLayout().policy;

/** A host+path scoped routing rule; evaluated after host-level deny. */
export interface PathRule {
  /** site pattern, same syntax as allow/deny entries */
  pattern: string;
  /** path patterns: "/api/*" prefix, "/health" exact, "*" everything */
  paths: string[];
  verdict: "allow" | "deny";
}

export interface TokenEntry {
  name: string;
  /** sha256 hex of the bearer token; the plaintext never touches the policy file */
  tokenHash: string;
  /** site patterns this token may use; empty list = token may use nothing */
  domains: string[];
  /** optional path scope: when set, the request path must match one pattern */
  paths?: string[] | null;
  /** ISO timestamp after which the token is denied (optional) */
  expiresAt?: string | null;
  /** total authorized-request budget over the token's lifetime (optional) */
  maxRequests?: number | null;
  /** sliding-window rate limit, authorized requests per minute (optional, enforced in-process) */
  rateLimitPerMin?: number | null;
  /** hard cap on cookies injected into ONE proxied request (optional; exceeding = 403, never a silent truncate) */
  maxCookies?: number | null;
  /** exact-name allowlist: only these cookie names may be injected for this token (optional) */
  cookieNames?: string[] | null;
  /** ISO timestamp of the last rotation (informational) */
  rotatedAt?: string | null;
}

/** Policy-wide defaults applied to any scoped token that does not set its own value. */
export interface TokenDefaults {
  maxCookies?: number | null;
  cookieNames?: string[] | null;
}

export interface Policy {
  version: 1;
  default: "allow" | "deny";
  deny: string[];
  allow: string[];
  /** host+path routing rules, evaluated after host-level deny, before token scope */
  routes?: PathRule[];
  tokens: TokenEntry[];
  /** when false, the admin token cannot drive /v1/request|check — management surface only.
   * Agents then MUST hold an explicitly minted scoped token. Default true (backward compat). */
  adminCanProxy?: boolean;
  /** cookie quantity controls inherited by scoped tokens without explicit values */
  defaults?: TokenDefaults;
  /** when true, the response-scrub opt-out (`scrubSecrets:false` / `--no-scrub`)
   * is refused at every injection entry point (daemon, CLI, MCP): a prompt-
   * injected agent cannot ask for the byte-faithful response that would carry
   * echoed credential values. Default false (the opt-out stays available but
   * audited); turn on with `policy scrub-required on`. */
  scrubRequired?: boolean;
}

export const EMPTY_POLICY: Policy = { version: 1, default: "allow", deny: [], allow: [], tokens: [] };

/**
 * One denial sentence for every entry point (daemon 403, CLI exit 2, MCP tool
 * error) when `scrubRequired=true` meets an explicit `scrubSecrets:false` /
 * `--no-scrub`: the agent learns the single way to comply instead of guessing
 * per transport.
 */
export const SCRUB_REQUIRED_MESSAGE =
  "policy denied: response scrubbing is mandatory (scrubRequired=true) — scrubSecrets:false / --no-scrub is refused; use the scrubbed response or ask the user to run `policy scrub-required off`";

/** True when the org posture forbids the byte-faithful response for this request. */
export function scrubOptOutDenied(policy: Policy, scrubSecrets: boolean | undefined): boolean {
  return policy.scrubRequired === true && scrubSecrets === false;
}

export type Verdict = "allow" | "deny";

export interface PolicyEvaluation {
  verdict: Verdict;
  /** which rule produced the verdict, for the audit log */
  reason: string;
  /** name of the matching scoped token, null for the admin token */
  tokenName: string | null;
}

/** An empty path ("" from a cleared env var) means "unset": `??` would have
 * treated it as a real file name and savePolicy's tmp+rename would have
 * landed on a stray `.tmp` in the cwd (read-cookies/.tmp incident). */
function nonEmptyPath(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

function policyFile(explicit?: string): string {
  return nonEmptyPath(explicit) ?? nonEmptyPath(process.env.READ_COOKIES_POLICY_FILE) ?? DEFAULT_POLICY_FILE;
}

export function loadPolicy(file?: string): Policy {
  const f = policyFile(file);
  // No policy file = no org posture: every opt-in hardening switch stays at
  // its backward-compatible default (allow-all, admin may proxy, scrubbing
  // opt-out merely audited). A hostile file cannot smuggle a permissive
  // posture in through the empty-policy path either.
  if (!existsSync(f)) return { ...EMPTY_POLICY, deny: [], allow: [], tokens: [], adminCanProxy: true, scrubRequired: false };
  const raw = JSON.parse(readFileSync(f, "utf8"));
  return normalizePolicy(raw);
}

export function normalizePolicy(raw: unknown): Policy {
  const r = (raw ?? {}) as Partial<Policy> & { domains?: { deny?: string[]; allow?: string[] } };
  // tolerate the nested "domains" shape as well as flat arrays
  const deny = r.deny ?? r.domains?.deny ?? [];
  const allow = r.allow ?? r.domains?.allow ?? [];
  return {
    version: 1,
    default: r.default === "deny" ? "deny" : "allow",
    deny: deny.map(String),
    allow: allow.map(String),
    routes: (r.routes ?? []).map((rt) => ({
      pattern: String(rt.pattern),
      paths: (rt.paths ?? []).map(String),
      verdict: rt.verdict === "allow" ? "allow" : "deny",
    })),
    adminCanProxy: r.adminCanProxy !== false,
    scrubRequired: r.scrubRequired === true,
    defaults: r.defaults === undefined ? undefined : {
      maxCookies: r.defaults.maxCookies ?? null,
      cookieNames: r.defaults.cookieNames === undefined || r.defaults.cookieNames === null ? null : r.defaults.cookieNames.map(String),
    },
    tokens: (r.tokens ?? []).map((t) => ({
      name: String(t.name),
      tokenHash: String(t.tokenHash),
      domains: (t.domains ?? []).map(String),
      paths: t.paths ?? null,
      expiresAt: t.expiresAt ?? null,
      maxRequests: t.maxRequests ?? null,
      rateLimitPerMin: t.rateLimitPerMin ?? null,
      maxCookies: t.maxCookies ?? null,
      cookieNames: t.cookieNames ?? null,
      rotatedAt: t.rotatedAt ?? null,
    })),
  };
}

/**
 * Merge a token's cookie controls with the policy defaults: the token's own
 * value wins; the policy default fills the gap; admin is exempt by design
 * (callers gate admin separately via adminCanProxy).
 */
export function effectiveCookieControls(policy: Policy, entry: TokenEntry | null): { maxCookies: number | null; cookieNames: string[] | null } {
  if (entry === null) return { maxCookies: null, cookieNames: null };
  return {
    maxCookies: entry.maxCookies ?? policy.defaults?.maxCookies ?? null,
    cookieNames: entry.cookieNames ?? policy.defaults?.cookieNames ?? null,
  };
}

/** Thrown by a gather wrapper when a token's maxCookies cap is exceeded. */
export class CookieCapError extends Error {
  readonly allowed: number;
  readonly candidates: number;
  constructor(allowed: number, candidates: number) {
    super(`cookie cap exceeded: ${candidates} cookies matched but the token allows ${allowed} per request`);
    this.name = "CookieCapError";
    this.allowed = allowed;
    this.candidates = candidates;
  }
}

/**
 * Path pattern match: "/api/*" is a prefix rule (matches /api and /api/deep/x),
 * "/health" is exact, "*" matches everything. A trailing slash on either side
 * is normalized away so "/api/" and "/api" behave identically.
 */
export function matchPathPattern(pattern: string, path: string): boolean {
  if (pattern === "*" || pattern === "/*") return true;
  const prefix = pattern.endsWith("/*");
  let base = prefix ? pattern.slice(0, -2) : pattern;
  base = base.length > 1 ? base.replace(/\/+$/, "") : base;
  const target = path.length > 1 ? path.replace(/\/+$/, "") : path;
  if (prefix) return target === base || target.startsWith(base + "/");
  return target === base;
}

export function savePolicy(policy: Policy, file?: string): void {
  const f = policyFile(file);
  if (f.trim() === "" || dirname(f) === "") {
    throw new Error(`refusing to write policy to an empty path ("${f}") — check READ_COOKIES_POLICY_FILE — it must point at a file, not an empty string`);
  }
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  // Atomic write (tmp + rename): a crash or concurrent reader must never see a
  // half-written policy — that file is the whole authorization state.
  const tmp = `${f}.tmp`;
  writeFileSync(tmp, JSON.stringify(policy, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, f);
}

/** Structural problems in a policy file; empty list means valid. */
export function validatePolicy(raw: unknown): string[] {
  const errors: string[] = [];
  const r = (raw ?? {}) as Partial<Policy>;
  if (r.default !== undefined && r.default !== "allow" && r.default !== "deny") {
    errors.push(`default must be "allow" or "deny", got ${JSON.stringify(r.default)}`);
  }
  const seenHashes = new Map<string, string>();
  const seenNames = new Set<string>();
  for (const [i, t] of (r.tokens ?? []).entries()) {
    if (typeof t.name !== "string" || t.name === "") errors.push(`tokens[${i}]: name must be a non-empty string`);
    else if (/[^A-Za-z0-9._-]/.test(t.name)) errors.push(`tokens[${i}]: name "${t.name}" contains invalid characters`);
    else if (seenNames.has(t.name)) errors.push(`tokens[${i}]: duplicate token name "${t.name}"`);
    else seenNames.add(t.name);
    if (typeof t.tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(t.tokenHash)) {
      errors.push(`tokens[${i}]: tokenHash must be 64 lowercase hex chars (sha256), got ${JSON.stringify(t.tokenHash)}`);
    } else if (seenHashes.has(t.tokenHash)) {
      errors.push(`tokens[${i}]: tokenHash duplicates token "${seenHashes.get(t.tokenHash)}"`);
    } else {
      seenHashes.set(t.tokenHash, String(t.name));
    }
    if (!Array.isArray(t.domains)) errors.push(`tokens[${i}]: domains must be an array of patterns`);
    for (const e of (t.expiresAt !== undefined && t.expiresAt !== null ? [t.expiresAt] : [])) {
      if (Number.isNaN(Date.parse(String(e)))) errors.push(`tokens[${i}]: expiresAt "${e}" is not a valid ISO date`);
    }
    for (const key of ["maxRequests", "rateLimitPerMin", "maxCookies"] as const) {
      const v = t[key];
      if (v !== undefined && v !== null && (typeof v !== "number" || !Number.isInteger(v) || v <= 0)) {
        errors.push(`tokens[${i}]: ${key} must be a positive integer or null`);
      }
    }
    if (t.cookieNames !== undefined && t.cookieNames !== null) {
      if (!Array.isArray(t.cookieNames)) errors.push(`tokens[${i}]: cookieNames must be an array of names`);
      else if (t.cookieNames.some((n) => typeof n !== "string" || n === "")) {
        errors.push(`tokens[${i}]: cookieNames entries must be non-empty strings`);
      }
    }
  }
  if (r.adminCanProxy !== undefined && typeof r.adminCanProxy !== "boolean") {
    errors.push("adminCanProxy must be a boolean");
  }
  if (r.scrubRequired !== undefined && typeof r.scrubRequired !== "boolean") {
    errors.push("scrubRequired must be a boolean");
  }
  if (r.defaults !== undefined && r.defaults !== null) {
    const d = r.defaults;
    if (d.maxCookies !== undefined && d.maxCookies !== null && (typeof d.maxCookies !== "number" || !Number.isInteger(d.maxCookies) || d.maxCookies <= 0)) {
      errors.push("defaults.maxCookies must be a positive integer or null");
    }
    if (d.cookieNames !== undefined && d.cookieNames !== null) {
      if (!Array.isArray(d.cookieNames)) errors.push("defaults.cookieNames must be an array of names");
      else if (d.cookieNames.some((n) => typeof n !== "string" || n === "")) {
        errors.push("defaults.cookieNames entries must be non-empty strings");
      }
    }
  }
  for (const key of ["deny", "allow"] as const) {
    for (const p of (r[key] ?? [])) {
      if (typeof p !== "string" || p.trim() === "") errors.push(`${key}: pattern must be a non-empty string`);
    }
  }
  for (const [i, rt] of (r.routes ?? []).entries()) {
    if (typeof rt.pattern !== "string" || rt.pattern.trim() === "") errors.push(`routes[${i}]: pattern must be a non-empty string`);
    if (!Array.isArray(rt.paths) || rt.paths.length === 0) errors.push(`routes[${i}]: paths must be a non-empty array`);
    if (rt.verdict !== "allow" && rt.verdict !== "deny") errors.push(`routes[${i}]: verdict must be allow|deny`);
  }
  for (const [i, t] of (r.tokens ?? []).entries()) {
    if (t.paths !== undefined && t.paths !== null && (!Array.isArray(t.paths) || t.paths.length === 0)) {
      errors.push(`tokens[${i}]: paths must be a non-empty array or null`);
    }
  }
  return errors;
}

/**
 * Hot reload: polls the policy file's mtime and re-reads it on change. The
 * callback receives the freshly loaded policy; a corrupt intermediate state
 * (partial write) keeps the previous policy — atomic saves make this a
 * rarely-taken safety net. Returns a disposer.
 */
export function watchPolicy(
  file: string | undefined,
  onChange: (policy: Policy) => void,
  intervalMs = 2000,
): () => void {
  const f = policyFile(file);
  let lastMtime = 0;
  try {
    lastMtime = statSync(f).mtimeMs;
  } catch {
    // file may not exist yet — first save triggers the reload
  }
  const timer = setInterval(() => {
    try {
      const m = statSync(f).mtimeMs;
      if (m !== lastMtime) {
        lastMtime = m;
        try {
          onChange(loadPolicy(f));
        } catch {
          // corrupt intermediate content: keep the previous policy in force
        }
      }
    } catch {
      // stat failed (file removed): keep the last known policy
    }
  }, Math.max(100, intervalMs));
  return () => clearInterval(timer);
}

/** Parse a human duration like "30d" | "12h" | "90m" into milliseconds. */
export function parseDuration(input: string): number {
  const m = /^(\d+)([smhd])$/.exec(input.trim());
  if (m === null) {
    throw new Error(`invalid duration "${input}" (expected forms like 90m, 12h, 30d)`);
  }
  const n = Number(m[1]);
  const unitMs = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "s" | "m" | "h" | "d"];
  return n * unitMs;
}

/** Site-level pattern match: "example.com" and "*.example.com" cover subdomains. */
export function matchDomainPattern(pattern: string, hostname: string): boolean {
  const p = pattern.toLowerCase().replace(/^\*\./, "").replace(/^\./, "");
  const h = hostname.toLowerCase();
  return h === p || h.endsWith(`.${p}`);
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function tokenFingerprint(token: string): string {
  return hashToken(token).slice(0, 12);
}

function findTokenEntry(policy: Policy, token: string): TokenEntry | null {
  const hash = hashToken(token);
  return policy.tokens.find((t) => t.tokenHash === hash) ?? null;
}

/**
 * Full evaluation for a (token, host) pair.
 * `isAdminToken` must be true only for the daemon's primary token.
 */
export function evaluate(policy: Policy, token: string, isAdminToken: boolean, hostname: string, pathname = "/"): PolicyEvaluation {
  const host = hostname.toLowerCase();
  const path = pathname || "/";
  const fp = tokenFingerprint(token);
  if (policy.deny.some((p) => matchDomainPattern(p, host))) {
    return { verdict: "deny", reason: `explicit deny: ${host}`, tokenName: null };
  }
  for (const route of policy.routes ?? []) {
    if (matchDomainPattern(route.pattern, host) && route.paths.some((p) => matchPathPattern(p, path))) {
      const reason = `route ${route.verdict}: ${route.pattern} [${route.paths.join(", ")}]`;
      return route.verdict === "allow"
        ? { verdict: "allow", reason, tokenName: null }
        : { verdict: "deny", reason, tokenName: null };
    }
  }
  if (!isAdminToken) {
    const entry = findTokenEntry(policy, token);
    if (entry === null) {
      return { verdict: "deny", reason: `unknown token (fp ${fp})`, tokenName: null };
    }
    if (entry.expiresAt !== undefined && entry.expiresAt !== null && Date.now() >= Date.parse(entry.expiresAt)) {
      return { verdict: "deny", reason: `token "${entry.name}" expired at ${entry.expiresAt}`, tokenName: entry.name };
    }
    if (!entry.domains.some((p) => matchDomainPattern(p, host))) {
      return { verdict: "deny", reason: `outside scope of token "${entry.name}"`, tokenName: entry.name };
    }
    if (entry.paths !== undefined && entry.paths !== null && entry.paths.length > 0 &&
        !entry.paths.some((p) => matchPathPattern(p, path))) {
      return { verdict: "deny", reason: `path ${path} outside scope of token "${entry.name}"`, tokenName: entry.name };
    }
    return { verdict: "allow", reason: `token scope "${entry.name}"`, tokenName: entry.name };
  }
  if (policy.allow.some((p) => matchDomainPattern(p, host))) {
    return { verdict: "allow", reason: `explicit allow: ${host}`, tokenName: null };
  }
  if (policy.default === "deny") {
    return { verdict: "deny", reason: "policy default deny", tokenName: null };
  }
  return { verdict: "allow", reason: "policy default allow", tokenName: null };
}

/** Create a scoped token: returns the plaintext once (caller shows it), stores only the hash. */
export function createScopedToken(
  policy: Policy,
  name: string,
  domains: string[],
  options: { expiresIn?: string; maxRequests?: number | null; rateLimitPerMin?: number | null; paths?: string[] | null; maxCookies?: number | null; cookieNames?: string[] | null } = {},
): { policy: Policy; token: string; entry: TokenEntry } {
  const clean = name.trim();
  if (clean === "" || /[^A-Za-z0-9._-]/.test(clean)) {
    throw new Error(`invalid token name "${name}" (allowed: A-Za-z0-9._-)`);
  }
  if (policy.tokens.some((t) => t.name === clean)) {
    throw new Error(`token name "${clean}" already exists`);
  }
  const entry: TokenEntry = {
    name: clean,
    tokenHash: "",
    domains: domains.map(String),
    paths: options.paths ?? null,
    expiresAt: options.expiresIn !== undefined ? new Date(Date.now() + parseDuration(options.expiresIn)).toISOString() : null,
    maxRequests: options.maxRequests ?? null,
    rateLimitPerMin: options.rateLimitPerMin ?? null,
    maxCookies: options.maxCookies ?? null,
    cookieNames: options.cookieNames ?? null,
    rotatedAt: null,
  };
  const token = `rct_${randomBytes(24).toString("base64url")}`;
  entry.tokenHash = hashToken(token);
  const next: Policy = { ...policy, tokens: [...policy.tokens, entry] };
  return { policy: next, token, entry };
}

/**
 * Rotate a token: new plaintext, same identity, scope and limits preserved.
 * The old hash is immediately gone from the policy — holders of the old
 * plaintext are cut off at the next evaluation.
 */
export function rotateScopedToken(policy: Policy, name: string): { policy: Policy; token: string } {
  const idx = policy.tokens.findIndex((t) => t.name === name);
  if (idx === -1) {
    throw new Error(`unknown token name "${name}"`);
  }
  const token = `rct_${randomBytes(24).toString("base64url")}`;
  const nextTokens = [...policy.tokens];
  const prev = nextTokens[idx];
  if (prev === undefined) {
    throw new Error(`unknown token name "${name}"`);
  }
  nextTokens[idx] = {
    name: prev.name,
    tokenHash: hashToken(token),
    domains: prev.domains,
    expiresAt: prev.expiresAt ?? null,
    maxRequests: prev.maxRequests ?? null,
    rateLimitPerMin: prev.rateLimitPerMin ?? null,
    rotatedAt: new Date().toISOString(),
  };
  return { policy: { ...policy, tokens: nextTokens }, token };
}

export function removeScopedToken(policy: Policy, name: string): Policy {
  const next = policy.tokens.filter((t) => t.name !== name);
  if (next.length === policy.tokens.length) {
    throw new Error(`unknown token name "${name}"`);
  }
  return { ...policy, tokens: next };
}

// ---- request-budget accounting (persisted separately from the policy) ----

export interface UsageEntry {
  /** total authorized requests charged to the token */
  count: number;
  updatedAt: string;
}

export interface UsageFile {
  version: 1;
  /** keyed by token hash — the plaintext/hashed form never leaves the machine */
  tokens: Record<string, UsageEntry>;
}

const DEFAULT_USAGE_FILE = join(
  workspaceRoot(),
  "usage.json",
);

export function usageFile(explicit?: string): string {
  return nonEmptyPath(explicit) ?? nonEmptyPath(process.env.READ_COOKIES_USAGE_FILE) ?? DEFAULT_USAGE_FILE;
}

export function loadUsage(file?: string): UsageFile {
  const f = usageFile(file);
  if (!existsSync(f)) return { version: 1, tokens: {} };
  try {
    const raw = JSON.parse(readFileSync(f, "utf8")) as Partial<UsageFile>;
    return { version: 1, tokens: raw.tokens ?? {} };
  } catch {
    return { version: 1, tokens: {} };
  }
}

/** Persist atomically, like the policy — same corruption argument applies. */
export function saveUsage(usage: UsageFile, file?: string): void {
  const f = usageFile(file);
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.tmp`;
  writeFileSync(tmp, JSON.stringify(usage, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, f);
}

/**
 * Charge one authorized request to a token and report the new state.
 * Returns allowed=false WITHOUT charging when the token's total budget
 * (`maxRequests`) is exhausted. Tokens without a budget always pass.
 */
export function chargeUsage(tokenHash: string, maxRequests: number | null | undefined, file?: string): { allowed: boolean; count: number } {
  const usage = loadUsage(file);
  const current = usage.tokens[tokenHash]?.count ?? 0;
  if (typeof maxRequests === "number" && maxRequests > 0 && current >= maxRequests) {
    return { allowed: false, count: current };
  }
  usage.tokens[tokenHash] = { count: current + 1, updatedAt: new Date().toISOString() };
  saveUsage(usage, file);
  return { allowed: true, count: current + 1 };
}
