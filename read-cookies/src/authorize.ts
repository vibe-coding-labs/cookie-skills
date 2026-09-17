/**
 * Agent authorization flow — the user decides, the credential expires.
 *
 * Semantics (as specified by the product owner):
 *   1. An agent calling the skill for the FIRST time cannot do anything; it
 *      runs `authorize request <name>` which only registers a pending
 *      request (no secrets, no capabilities).
 *   2. The USER approves: `authorize approve <name> --days 7|30 [...]`.
 *      That mints a scoped token bound to the agent, with an absolute
 *      expiry — one week, 30 days, whatever the user chooses. The
 *      plaintext lands in a 0600 per-agent file the agent can read, never
 *      through the chat transcript.
 *   3. Within the validity window NO re-authorization is needed. Once it
 *      expires the daemon denies with `403 token expired` and the flow
 *      starts again at step 1 (re-approval re-mints and invalidates the
 *      old credential).
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  createScopedToken,
  loadPolicy,
  removeScopedToken,
  savePolicy,
  validatePolicy,
  type Policy,
  type TokenEntry,
} from "./policy.ts";
import { AuditLog } from "./audit.ts";

export function authorizeHome(home: string = process.env.READ_COOKIES_HOME ?? `${process.env.HOME}/.read-cookies`): string {
  return home;
}

export function pendingFile(agent: string, home: string = authorizeHome()): string {
  return join(home, "authorize", `${agent}.pending.json`);
}

export function agentTokenFile(agent: string, home: string = authorizeHome()): string {
  return join(home, "agents", `${agent}.token`);
}

export interface PendingRequest {
  agent: string;
  /** random code echoed back so the user approves the right request */
  code: string;
  domains: string[];
  requestedAt: string;
}

export interface AuthorizeBinding {
  agent: string;
  expiresAt: string | null;
  /** days left (fractional, floor 0) — null when no expiry is set */
  daysLeft: number | null;
  expired: boolean;
  domains: string[];
  maxCookies: number | null;
  cookieNames: string[] | null;
}

function readPending(agent: string, home: string = authorizeHome()): PendingRequest | null {
  const f = pendingFile(agent, home);
  try {
    if (!existsSync(f)) return null;
    return JSON.parse(readFileSync(f, "utf8")) as PendingRequest;
  } catch {
    return null;
  }
}

// home is threaded through EVERY file access: freezing paths at the default
// would send test/isolated runs into the real ~/.read-cookies (STORE_FILE lesson).
function writePending(req: PendingRequest, home: string = authorizeHome()): void {
  const f = pendingFile(req.agent, home);
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  writeFileSync(f, JSON.stringify(req, null, 2) + "\n", { mode: 0o600 });
}

function bindingOf(entry: TokenEntry): AuthorizeBinding {
  const expiresMs = entry.expiresAt !== undefined && entry.expiresAt !== null ? Date.parse(entry.expiresAt) : NaN;
  const expired = !Number.isNaN(expiresMs) && Date.now() >= expiresMs;
  const daysLeft = Number.isNaN(expiresMs) ? null : Math.max(0, (expiresMs - Date.now()) / 86_400_000);
  return {
    agent: entry.name,
    expiresAt: entry.expiresAt ?? null,
    daysLeft,
    expired,
    domains: entry.domains,
    maxCookies: entry.maxCookies ?? null,
    cookieNames: entry.cookieNames ?? null,
  };
}

function validName(agent: string): void {
  if (agent === "" || /[^A-Za-z0-9._-]/.test(agent)) {
    throw new Error(`invalid agent name "${agent}" (allowed: A-Za-z0-9._-)`);
  }
}

/**
 * Step 1 (agent-run): register a pending request. Never grants anything —
 * it is a note on the user's desk. If a valid credential already exists the
 * agent is told so (no re-authorization inside the validity window).
 */
export function requestAuthorization(agent: string, domains: string[] = [], home: string = authorizeHome()): { status: "valid" | "expired" | "pending"; binding?: AuthorizeBinding; code?: string } {
  validName(agent);
  const policy = loadPolicy(join(home, "policy.json"));
  const entry = policy.tokens.find((t) => t.name === agent);
  if (entry !== undefined) {
    const binding = bindingOf(entry);
    if (!binding.expired) {
      return { status: "valid", binding };
    }
  }
  const existing = entry !== undefined ? bindingOf(entry) : null;
  const code = randomBytes(3).toString("hex"); // 6 hex chars, enough to disambiguate
  writePending({ agent, code, domains, requestedAt: new Date().toISOString() }, home);
  return { status: existing !== null ? "expired" : "pending", code };
}

/**
 * Step 2 (user-run): THE authorization act. Mints (or re-mints) the scoped
 * token bound to the agent with `--days` TTL, stores only the hash in the
 * policy, drops the plaintext into the per-agent 0600 file, and consumes
 * any pending request. A previous credential for the same agent — expired
 * or still valid — is replaced and thereby invalidated.
 */
export function approveAuthorization(
  agent: string,
  options: { days: number; domains?: string[]; maxCookies?: number | null; cookieNames?: string[] | null } ,
  home: string = authorizeHome(),
): { binding: AuthorizeBinding; tokenFile: string } {
  validName(agent);
  if (!Number.isInteger(options.days) || options.days <= 0) {
    throw new Error(`--days expects a positive integer (e.g. 7 or 30), got ${options.days}`);
  }
  const pending = readPending(agent, home);
  const domains = (options.domains !== undefined && options.domains.length > 0)
    ? options.domains
    : pending?.domains ?? [];
  if (domains.length === 0) {
    throw new Error(`no domains for "${agent}" — pass --domains or have the agent include them in its request`);
  }

  const policyFile = join(home, "policy.json");
  let policy = loadPolicy(policyFile);
  // Re-authorization replaces the previous credential outright: the old
  // hash is removed so the old plaintext (if anyone kept it) dies here.
  if (policy.tokens.some((t) => t.name === agent)) {
    policy = removeScopedToken(policy, agent);
  }
  const { policy: next, token, entry } = createScopedToken(policy, agent, domains, {
    expiresIn: `${options.days}d`,
    maxCookies: options.maxCookies ?? null,
    cookieNames: options.cookieNames ?? null,
  });
  savePolicy(next, policyFile);

  // Plaintext goes to the per-agent file (0600), never to stdout alone —
  // the agent picks it up via READ_COOKIES_TOKEN_FILE / --token-file.
  const tFile = agentTokenFile(agent, home);
  mkdirSync(dirname(tFile), { recursive: true, mode: 0o700 });
  writeFileSync(tFile, token + "\n", { mode: 0o600 });

  rmSync(pendingFile(agent, home), { force: true });

  const audit = new AuditLog({ file: join(home, "audit.log") });
  audit.write({ event: "authorize_grant", detail: `agent=${agent} days=${options.days} domains=${domains.join(",")}` });

  return { binding: bindingOf(entry), tokenFile: tFile };
}

/** Binding view for `authorize status`; null when the agent has none. */
export function authorizationStatus(agent: string, home: string = authorizeHome()): AuthorizeBinding | null {
  validName(agent);
  const policy = loadPolicy(join(home, "policy.json"));
  const entry = policy.tokens.find((t) => t.name === agent);
  return entry !== undefined ? bindingOf(entry) : null;
}

/** All current bindings + pending requests (for `authorize status` with no name). */
export function listAuthorizations(home: string = authorizeHome()): { bindings: AuthorizeBinding[]; pending: PendingRequest[] } {
  const policy = loadPolicy(join(home, "policy.json"));
  const bindings = policy.tokens.map(bindingOf);
  const pending: PendingRequest[] = [];
  const dir = join(home, "authorize");
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".pending.json")) continue;
      const p = readPending(f.replace(/\.pending\.json$/, ""), home);
      if (p !== null) pending.push(p);
    }
  }
  return { bindings, pending };
}

/**
 * Step 3 (user-run, when needed): kill the credential now. The token file
 * is removed and the policy entry deleted — holders of the plaintext are
 * cut off at the next request.
 */
export function revokeAuthorization(agent: string, home: string = authorizeHome()): { revoked: boolean } {
  validName(agent);
  const policyFile = join(home, "policy.json");
  const policy = loadPolicy(policyFile);
  const existed = policy.tokens.some((t) => t.name === agent);
  let next: Policy = policy;
  if (existed) {
    next = removeScopedToken(policy, agent);
    const errors = validatePolicy(next);
    if (errors.length > 0) throw new Error(`policy invalid after revoke: ${errors.join("; ")}`);
    savePolicy(next, policyFile);
  }
  rmSync(agentTokenFile(agent, home), { force: true });
  rmSync(pendingFile(agent, home), { force: true });
  if (existed) {
    new AuditLog({ file: join(home, "audit.log") }).write({ event: "authorize_revoke", detail: `agent=${agent}` });
  }
  return { revoked: existed };
}

