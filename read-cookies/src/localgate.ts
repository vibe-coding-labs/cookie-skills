/**
 * The local-command gate: CLI `send`/`check` must be governed by the same
 * policy engine as the daemon.
 *
 * Rationale: an agent that can run a shell can run `node src/cli.ts send`
 * directly. If that path skipped policy, every deny rule / lockdown /
 * token cap would be advisory only — a prompt-injected agent would simply
 * bypass the daemon. So every cookie injection point (daemon, MCP, CLI)
 * funnels through `evaluate()` + the token's cookie controls.
 *
 * Identity is resolved in this order:
 *   1. an explicit token (tests) or the token file from `--token-file`
 *   2. `READ_COOKIES_TOKEN_FILE` (the per-agent credential the user approved)
 *   3. the daemon's own token file
 *   4. nothing — an anonymous local caller. It is treated as the ADMIN
 *      identity (the local user's own machine), so `policy.adminCanProxy=false`
 *      still forces a scoped token: without one, nothing is injected.
 *
 * A missing policy file keeps the historical local behavior: allow everything,
 * no token required (policy is opt-in hardening).
 */
import { existsSync, readFileSync } from "node:fs";
import { AuditLog } from "./audit.ts";
import {
  CookieCapError,
  chargeUsage,
  effectiveCookieControls,
  evaluate,
  hashToken,
  loadPolicy,
  tokenFingerprint,
  type Policy,
  type TokenEntry,
} from "./policy.ts";
import type { CookieGatherer } from "./httpproxy.ts";
import { workspaceLayout } from "./workspace.ts";

export class LocalGateDenied extends Error {
  readonly event: "policy_deny" | "rate_limited" | "budget_exhausted";
  readonly status: 403 | 429;
  constructor(message: string, event: "policy_deny" | "rate_limited" | "budget_exhausted" = "policy_deny", status: 403 | 429 = 403) {
    super(message);
    this.name = "LocalGateDenied";
    this.event = event;
    this.status = status;
  }
}

export interface LocalGateOptions {
  /** policy source; defaults to READ_COOKIES_POLICY_FILE or the workspace policy */
  policyFile?: string;
  /** token file: --token-file, defaults to READ_COOKIES_TOKEN_FILE when unset */
  tokenFile?: string | null;
  /** plaintext token (tests); wins over tokenFile */
  token?: string | null;
  audit?: AuditLog;
  /** usage (budget) file override (tests) */
  usageFile?: string;
  /** fingerprint label used when the caller is anonymous */
  anonymousFp?: string;
}

export interface LocalGate {
  gather: CookieGatherer;
  /** fingerprint recorded in the audit log */
  tokenFp: string;
  tokenName: string | null;
  policy: Policy;
  entry: TokenEntry | null;
}

/** Sliding-window rate buckets, process-local (same semantics as the daemon). */
const rateBuckets = new Map<string, number[]>();

function rateAllowed(tokenHash: string, limitPerMin: number | null | undefined): boolean {
  if (typeof limitPerMin !== "number" || limitPerMin <= 0) return true;
  const now = Date.now();
  const bucket = (rateBuckets.get(tokenHash) ?? []).filter((t) => t > now - 60_000);
  if (bucket.length >= limitPerMin) {
    rateBuckets.set(tokenHash, bucket);
    return false;
  }
  bucket.push(now);
  rateBuckets.set(tokenHash, bucket);
  return true;
}

/** Wrap a gatherer with a token's cookie controls (names first, then the cap). */
export function withCookieControls(base: CookieGatherer, policy: Policy, entry: TokenEntry | null): CookieGatherer {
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

function readTokenFile(file: string): string {
  if (!existsSync(file)) {
    throw new LocalGateDenied(`token file not found: ${file} — the user must approve access first (authorize approve <agent>)`);
  }
  const token = readFileSync(file, "utf8").trim();
  if (token === "") {
    throw new LocalGateDenied(`token file is empty: ${file} — re-run authorize approve <agent>`);
  }
  return token;
}

export function gateLocalRequest(
  target: { url: string; authOrigin?: string | null },
  base: CookieGatherer,
  options: LocalGateOptions = {},
): LocalGate {
  const audit = options.audit ?? new AuditLog();
  const policyFile = options.policyFile ?? process.env.READ_COOKIES_POLICY_FILE ?? workspaceLayout().policy;
  const policy = loadPolicy(policyFile);

  // Opt-in hardening: no policy file means the historical allow-all local CLI.
  if (!existsSync(policyFile)) {
    return { gather: base, tokenFp: options.anonymousFp ?? "local-cli", tokenName: null, policy, entry: null };
  }

  let url: URL;
  try {
    url = new URL(target.url);
  } catch {
    throw new LocalGateDenied(`invalid url: ${target.url}`);
  }

  // ---- identity ----
  let token: string | null = null;
  if (options.token !== null && options.token !== undefined && options.token !== "") {
    token = options.token;
  } else {
    const tokenFile = options.tokenFile !== null && options.tokenFile !== undefined && options.tokenFile !== ""
      ? options.tokenFile
      : (process.env.READ_COOKIES_TOKEN_FILE ?? "");
    if (tokenFile !== "") token = readTokenFile(tokenFile);
  }

  const adminToken = ((): string | null => {
    const f = workspaceLayout().token;
    try {
      return existsSync(f) ? readFileSync(f, "utf8").trim() : null;
    } catch {
      return null;
    }
  })();
  const isAdmin = token === null || (adminToken !== null && token === adminToken);
  const fp = token === null ? (options.anonymousFp ?? "local-cli") : tokenFingerprint(token);
  const tokenOrEmpty = token ?? "";

  const deny = (reason: string, status: 403 | 429 = 403): never => {
    audit.write({ event: status === 429 ? "rate_limited" : "policy_deny", tokenFp: fp, url: target.url, detail: reason });
    throw new LocalGateDenied(`policy denied: ${reason}`, status === 429 ? "rate_limited" : "policy_deny", status);
  };

  const verdict = evaluate(policy, tokenOrEmpty, isAdmin, url.hostname, url.pathname);
  if (verdict.verdict !== "allow") deny(verdict.reason);
  if (isAdmin && policy.adminCanProxy === false) {
    deny("admin proxy disabled (adminCanProxy=false) — mint a scoped token with `policy token add` and pass --token-file");
  }

  const entry = isAdmin
    ? null
    : (policy.tokens.find((t) => t.tokenHash === hashToken(tokenOrEmpty)) ?? null);

  // A credential injected from localStorage is a capability for ITS origin too.
  if (target.authOrigin !== undefined && target.authOrigin !== null) {
    let authHost: string;
    try {
      authHost = new URL(target.authOrigin).hostname;
    } catch {
      throw new LocalGateDenied(`invalid --auth-origin: ${target.authOrigin}`);
    }
    const authVerdict = evaluate(policy, tokenOrEmpty, isAdmin, authHost, "/");
    if (authVerdict.verdict !== "allow") deny(`credential origin: ${authVerdict.reason}`);
  }

  if (entry !== null) {
    if (!rateAllowed(hashToken(tokenOrEmpty), entry.rateLimitPerMin)) {
      deny(`rate limit exceeded for token "${entry.name}" (${entry.rateLimitPerMin}/min)`, 429);
    }
    const charged = chargeUsage(hashToken(tokenOrEmpty), entry.maxRequests, options.usageFile);
    if (!charged.allowed) {
      audit.write({ event: "budget_exhausted", tokenFp: fp, tokenName: entry.name, url: target.url, detail: `maxRequests=${entry.maxRequests}` });
      throw new LocalGateDenied(
        `policy denied: token "${entry.name}" exhausted its request budget (maxRequests=${entry.maxRequests})`,
        "budget_exhausted",
      );
    }
  }

  // Redirect hops are re-scoped cookies by executeProxiedRequest; enforce the
  // same policy on every hop's host so a redirect cannot land somewhere the
  // policy forbids while still carrying cookies.
  const controlled = withCookieControls(base, policy, entry);
  const gather: CookieGatherer = async (hopUrl, spec) => {
    const hopVerdict = evaluate(policy, tokenOrEmpty, isAdmin, hopUrl.hostname, hopUrl.pathname);
    if (hopVerdict.verdict !== "allow") {
      audit.write({ event: "policy_deny", tokenFp: fp, tokenName: entry?.name ?? null, url: hopUrl.toString(), detail: `redirect hop: ${hopVerdict.reason}` });
      throw new LocalGateDenied(`policy denied (redirect hop ${hopUrl.hostname}): ${hopVerdict.reason}`);
    }
    return controlled(hopUrl, spec);
  };

  return { gather, tokenFp: fp, tokenName: entry?.name ?? null, policy, entry };
}
