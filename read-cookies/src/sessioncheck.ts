/**
 * Session health check: answers "is this login session still usable?" with a
 * tri-state result and zero credential exposure. The caller supplies explicit
 * expectations; without them the result is `null` (unknown) plus raw facts —
 * the tool refuses to guess login state from heuristics it cannot defend.
 */
import type { ProxyResponse } from "./httpproxy.ts";

export interface CheckRules {
  /** expected upstream HTTP status (default 200 when any other rule is set) */
  expectStatus?: number;
  /** substrings that must appear in the response body (e.g. the username) */
  indicators?: string[];
  /** substrings that must NOT appear (e.g. "sign in", "login-form") */
  notIndicators?: string[];
}

export interface CheckResult {
  url: string;
  finalUrl: string;
  httpStatus: number;
  redirects: number;
  /** true / false per the supplied rules; null when no rules were given */
  loggedIn: boolean | null;
  matched: string[];
  failed: string[];
  /** raw facts for the caller to reason about */
  facts: {
    contentType: string | null;
    setCookieCount: number;
    bytes: number;
    cookiesInjected: { browser: string; host: string; count: number }[];
    errors: string[];
  };
}

export function evaluateCheck(response: ProxyResponse, rules: CheckRules): CheckResult {
  const hasRules = rules.expectStatus !== undefined ||
    (rules.indicators?.length ?? 0) > 0 || (rules.notIndicators?.length ?? 0) > 0;
  const body = response.body ?? "";
  const matched: string[] = [];
  const failed: string[] = [];

  const statusOk = rules.expectStatus === undefined || response.status === rules.expectStatus;
  if (rules.expectStatus !== undefined) {
    (statusOk ? matched : failed).push(`status=${response.status}`);
  }
  for (const ind of rules.indicators ?? []) {
    (body.includes(ind) ? matched : failed).push(`indicator:${ind}`);
  }
  for (const ind of rules.notIndicators ?? []) {
    (!body.includes(ind) ? matched : failed).push(`not-indicator:${ind}`);
  }

  const loggedIn = hasRules ? (failed.length === 0) : null;
  return {
    url: response.url,
    finalUrl: response.url,
    httpStatus: response.status,
    redirects: response.redirectChain.length,
    loggedIn,
    matched,
    failed,
    facts: {
      contentType: response.contentType,
      setCookieCount: response.setCookieCount,
      bytes: response.bytes,
      cookiesInjected: response.cookiesInjected,
      errors: response.truncated ? ["body truncated for inline display"] : [],
    },
  };
}
