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
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_POLICY_DIR = join(homedir(), ".read-cookies");
export const DEFAULT_POLICY_FILE = join(process.env.READ_COOKIES_HOME ?? DEFAULT_POLICY_DIR, "policy.json");

export interface TokenEntry {
  name: string;
  /** sha256 hex of the bearer token; the plaintext never touches the policy file */
  tokenHash: string;
  /** site patterns this token may use; empty list = token may use nothing */
  domains: string[];
}

export interface Policy {
  version: 1;
  default: "allow" | "deny";
  deny: string[];
  allow: string[];
  tokens: TokenEntry[];
}

export const EMPTY_POLICY: Policy = { version: 1, default: "allow", deny: [], allow: [], tokens: [] };

export type Verdict = "allow" | "deny";

export interface PolicyEvaluation {
  verdict: Verdict;
  /** which rule produced the verdict, for the audit log */
  reason: string;
  /** name of the matching scoped token, null for the admin token */
  tokenName: string | null;
}

function policyFile(explicit?: string): string {
  return explicit ?? process.env.READ_COOKIES_POLICY_FILE ?? DEFAULT_POLICY_FILE;
}

export function loadPolicy(file?: string): Policy {
  const f = policyFile(file);
  if (!existsSync(f)) return { ...EMPTY_POLICY, deny: [], allow: [], tokens: [] };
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
    tokens: (r.tokens ?? []).map((t) => ({
      name: String(t.name),
      tokenHash: String(t.tokenHash),
      domains: (t.domains ?? []).map(String),
    })),
  };
}

export function savePolicy(policy: Policy, file?: string): void {
  const f = policyFile(file);
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  writeFileSync(f, JSON.stringify(policy, null, 2) + "\n", { mode: 0o600 });
  chmodSync(f, 0o600);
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
export function evaluate(policy: Policy, token: string, isAdminToken: boolean, hostname: string): PolicyEvaluation {
  const host = hostname.toLowerCase();
  const fp = tokenFingerprint(token);
  if (policy.deny.some((p) => matchDomainPattern(p, host))) {
    return { verdict: "deny", reason: `explicit deny: ${host}`, tokenName: null };
  }
  if (!isAdminToken) {
    const entry = findTokenEntry(policy, token);
    if (entry === null) {
      return { verdict: "deny", reason: `unknown token (fp ${fp})`, tokenName: null };
    }
    if (!entry.domains.some((p) => matchDomainPattern(p, host))) {
      return { verdict: "deny", reason: `outside scope of token "${entry.name}"`, tokenName: entry.name };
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
export function createScopedToken(policy: Policy, name: string, domains: string[]): { policy: Policy; token: string } {
  const clean = name.trim();
  if (clean === "" || /[^A-Za-z0-9._-]/.test(clean)) {
    throw new Error(`invalid token name "${name}" (allowed: A-Za-z0-9._-)`);
  }
  if (policy.tokens.some((t) => t.name === clean)) {
    throw new Error(`token name "${clean}" already exists`);
  }
  const token = `rct_${randomBytes(24).toString("base64url")}`;
  const next: Policy = {
    ...policy,
    tokens: [...policy.tokens, { name: clean, tokenHash: hashToken(token), domains: domains.map(String) }],
  };
  return { policy: next, token };
}
