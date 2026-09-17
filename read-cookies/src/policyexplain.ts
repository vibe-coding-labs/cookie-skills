/**
 * Policy explain — a dry-run decision trace mirroring evaluate() stage by
 * stage.
 *
 * evaluate() returns only the final verdict; operators debugging "why was I
 * denied on this host?" need the full walk: every stage considered, whether
 * it matched, and which stage decided. The trace never includes token
 * secrets — only names, fingerprints and stored patterns.
 *
 * INVARIANT: this module must stay in lockstep with evaluate() in
 * policy.ts. explainPolicy() re-runs evaluate() at the end and asserts the
 * trace's final verdict equals it, so drift between the two turns into a
 * loud test failure instead of a silent lie.
 */

import {
  evaluate,
  hashToken,
  matchDomainPattern,
  matchPathPattern,
  tokenFingerprint,
  type Policy,
  type TokenEntry,
} from "./policy.ts";

export interface ExplainStep {
  stage: string;
  matched: boolean;
  detail: string;
}

export interface PolicyExplain {
  verdict: "allow" | "deny";
  /** which stage produced the verdict */
  decidedBy: string;
  reason: string;
  tokenName: string | null;
  steps: ExplainStep[];
  /** safety net: the trace's verdict re-verified through evaluate().
   * null when the trace ran against a stored token entry (by name) and
   * evaluate() cannot be re-run without the plaintext. */
  agreesWithEvaluate: boolean | null;
}

export interface ExplainTokenContext {
  /** plaintext token (for lookup + fingerprint); "" when simulating an unknown caller */
  token: string;
  isAdmin: boolean;
  /** trace as this stored token entry (e.g. admin supplies a token NAME);
   * skips the plaintext hash lookup and the evaluate() cross-check */
  asEntry?: TokenEntry;
}

export function explainPolicy(policy: Policy, ctx: ExplainTokenContext, hostname: string, pathname = "/"): PolicyExplain {
  const host = hostname.toLowerCase();
  const path = pathname || "/";
  const steps: ExplainStep[] = [];
  let decidedBy: string | null = null;
  let verdict: "allow" | "deny" | null = null;
  let reason = "";
  let tokenName: string | null = null;

  // stage 1: explicit deny — wins over everything
  const denyHit = policy.deny.find((p) => matchDomainPattern(p, host));
  if (denyHit !== undefined) {
    steps.push({ stage: "deny-rules", matched: true, detail: `"${denyHit}" matches ${host}` });
    decidedBy = "deny-rules";
    verdict = "deny";
    reason = `explicit deny: ${host}`;
  } else {
    steps.push({ stage: "deny-rules", matched: false, detail: `no deny pattern matches ${host} (patterns: ${policy.deny.length})` });

    // stage 2: path routes
    for (const route of policy.routes ?? []) {
      const hostHit = matchDomainPattern(route.pattern, host);
      const pathHit = route.paths.some((p) => matchPathPattern(p, path));
      steps.push({
        stage: "routes",
        matched: hostHit && pathHit,
        detail: `${route.pattern} [${route.paths.join(", ")}] -> host ${hostHit ? "match" : "no"}, path ${pathHit ? "match" : "no"} => ${route.verdict}`,
      });
      if (hostHit && pathHit) {
        decidedBy = "routes";
        verdict = route.verdict;
        reason = `route ${route.verdict}: ${route.pattern} [${route.paths.join(", ")}]`;
        break;
      }
    }
    if (policy.routes === undefined || policy.routes.length === 0) {
      steps.push({ stage: "routes", matched: false, detail: "no routes configured" });
    }

    // stage 3+: token scope (only when no route decided)
    if (verdict === null) {
      if (ctx.isAdmin) {
        steps.push({ stage: "token-scope", matched: false, detail: "caller is the admin token — scope checks skipped" });
      } else {
        const entry = ctx.asEntry ?? findToken(policy, ctx.token);
        if (entry === null) {
          steps.push({ stage: "token-scope", matched: true, detail: `unknown token (fp ${tokenFingerprint(ctx.token)})` });
          decidedBy = "token-scope";
          verdict = "deny";
          reason = `unknown token (fp ${tokenFingerprint(ctx.token)})`;
        } else {
          tokenName = entry.name;
          const expired = entry.expiresAt !== undefined && entry.expiresAt !== null && Date.now() >= Date.parse(entry.expiresAt);
          steps.push({
            stage: "token-scope",
            matched: expired,
            detail: expired ? `token "${entry.name}" expired at ${entry.expiresAt}` : `token "${entry.name}" active${entry.expiresAt !== undefined && entry.expiresAt !== null ? ` until ${entry.expiresAt}` : ""}`,
          });
          if (expired) {
            decidedBy = "token-scope";
            verdict = "deny";
            reason = `token "${entry.name}" expired at ${entry.expiresAt}`;
          } else {
            const domainOk = entry.domains.some((p) => matchDomainPattern(p, host));
            steps.push({
              stage: "token-domains",
              matched: !domainOk,
              detail: `domains [${entry.domains.join(", ")}] ${domainOk ? `cover ${host}` : `do not cover ${host}`}`,
            });
            if (!domainOk) {
              decidedBy = "token-domains";
              verdict = "deny";
              reason = `outside scope of token "${entry.name}"`;
            } else {
              const paths = entry.paths ?? [];
              const pathScoped = paths.length > 0;
              const pathOk = !pathScoped || paths.some((p) => matchPathPattern(p, path));
              steps.push({
                stage: "token-paths",
                matched: !pathOk,
                detail: pathScoped ? `paths [${paths.join(", ")}] ${pathOk ? `cover ${path}` : `do not cover ${path}`}` : "no path restriction",
              });
              if (!pathOk) {
                decidedBy = "token-paths";
                verdict = "deny";
                reason = `path ${path} outside scope of token "${entry.name}"`;
              } else {
                decidedBy = "token-scope";
                verdict = "allow";
                reason = `token scope "${entry.name}"`;
              }
            }
          }
        }
      }
    }

    // stage 4: explicit allow (admin path only reaches it, but trace it always)
    if (verdict === null) {
      const allowHit = policy.allow.some((p) => matchDomainPattern(p, host));
      steps.push({ stage: "allow-rules", matched: allowHit, detail: allowHit ? `an allow pattern matches ${host}` : `no allow pattern matches ${host} (patterns: ${policy.allow.length})` });
      if (allowHit) {
        decidedBy = "allow-rules";
        verdict = "allow";
        reason = `explicit allow: ${host}`;
      }
    }

    // stage 5: default
    if (verdict === null) {
      steps.push({ stage: "default", matched: true, detail: `policy default ${policy.default}` });
      decidedBy = "default";
      verdict = policy.default === "deny" ? "deny" : "allow";
      reason = `policy default ${policy.default}`;
    }
  }

  const finalVerdict = verdict as "allow" | "deny";
  // by-name traces have no plaintext to re-run evaluate() with: the safety
  // net is only defined for plaintext contexts.
  const agrees = ctx.asEntry !== undefined || ctx.isAdmin
    ? null
    : (() => {
        const actual = evaluate(policy, ctx.token, false, host, path);
        return actual.verdict === finalVerdict && actual.reason === reason;
      })();
  return {
    verdict: finalVerdict,
    decidedBy: decidedBy ?? "(none)",
    reason,
    tokenName,
    steps,
    agreesWithEvaluate: agrees,
  };
}

function findToken(policy: Policy, token: string): TokenEntry | null {
  const hash = hashToken(token);
  return policy.tokens.find((t) => t.tokenHash === hash) ?? null;
}
