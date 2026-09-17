import test from "node:test";
import assert from "node:assert/strict";
import { explainPolicy } from "../src/policyexplain.ts";
import { hashToken, normalizePolicy, type Policy } from "../src/policy.ts";

function policyOf(patch: Partial<Policy>): Policy {
  return normalizePolicy({ version: 1, default: "allow", deny: [], allow: [], tokens: [], ...patch });
}

const ADMIN = { token: "admin-token-real", isAdmin: true };

test("explain: deny rule decides first and the trace shows it", () => {
  const p = policyOf({ deny: ["bank.com"] });
  const x = explainPolicy(p, ADMIN, "bank.com");
  assert.equal(x.verdict, "deny");
  assert.equal(x.decidedBy, "deny-rules");
  assert.equal(x.steps[0]?.matched, true);
  assert.equal(x.steps[0]?.stage, "deny-rules");
  assert.equal(x.agreesWithEvaluate, null, "admin traces cannot re-run evaluate (no cross-check)");
  // the same host as an unknown scoped caller agrees with evaluate
  const scoped = explainPolicy(p, { token: "nope", isAdmin: false }, "bank.com");
  assert.equal(scoped.verdict, "deny");
  assert.equal(scoped.agreesWithEvaluate, true);
});

test("explain: route hit records host/path match and verdict", () => {
  const p = policyOf({ routes: [{ pattern: "github.com", paths: ["/api/*"], verdict: "allow" }] });
  const x = explainPolicy(p, ADMIN, "github.com", "/api/users");
  assert.equal(x.verdict, "allow");
  assert.equal(x.decidedBy, "routes");
  assert.ok(x.steps.some((s) => s.stage === "routes" && s.matched && s.detail.includes("/api/*")));
  // same route, different path: trace shows host match but path miss, falls to default
  const y = explainPolicy(p, ADMIN, "github.com", "/settings");
  assert.equal(y.verdict, "allow", "default allow");
  assert.equal(y.decidedBy, "default");
  assert.ok(y.steps.some((s) => s.stage === "routes" && !s.matched));
});

test("explain: unknown scoped token traced with fingerprint, never the secret", () => {
  const p = policyOf({ default: "deny" });
  const x = explainPolicy(p, { token: "super-secret-token", isAdmin: false }, "github.com");
  assert.equal(x.verdict, "deny");
  assert.equal(x.decidedBy, "token-scope");
  assert.ok(x.reason.includes("unknown token"));
  assert.ok(!JSON.stringify(x).includes("super-secret-token"), "the trace must not echo the token");
  assert.ok(x.reason.includes("fp "), "fingerprint is fine");
});

test("explain: expired token shows expiry in the trace", () => {
  const p = policyOf({
    tokens: [{ name: "ci", tokenHash: hashToken("ci-token"), domains: ["github.com"], expiresAt: "2020-01-01T00:00:00Z" }],
  });
  const x = explainPolicy(p, { token: "ci-token", isAdmin: false }, "github.com");
  assert.equal(x.verdict, "deny");
  assert.equal(x.tokenName, "ci");
  assert.ok(x.steps.some((s) => s.stage === "token-scope" && s.matched && s.detail.includes("expired")));
  assert.equal(x.agreesWithEvaluate, true);
});

test("explain: domain miss and path restriction are separate trace stages", () => {
  const p = policyOf({
    default: "deny",
    tokens: [{ name: "ci", tokenHash: hashToken("ci-token"), domains: ["github.com"], paths: ["/api/*"] }],
  });
  const domainMiss = explainPolicy(p, { token: "ci-token", isAdmin: false }, "gitlab.com");
  assert.equal(domainMiss.decidedBy, "token-domains");
  assert.ok(domainMiss.steps.some((s) => s.stage === "token-domains" && !s.matched === false));

  const pathMiss = explainPolicy(p, { token: "ci-token", isAdmin: false }, "github.com", "/settings");
  assert.equal(pathMiss.verdict, "deny");
  assert.equal(pathMiss.decidedBy, "token-paths");

  const bothOk = explainPolicy(p, { token: "ci-token", isAdmin: false }, "github.com", "/api/one");
  assert.equal(bothOk.verdict, "allow");
  assert.equal(bothOk.decidedBy, "token-scope");
  assert.ok(bothOk.steps.some((s) => s.stage === "token-paths" && !s.matched && s.detail.includes("cover /api/one")));
  assert.equal(bothOk.agreesWithEvaluate, true);
});

test("explain: admin skips scope stage; default deny traced as the decider", () => {
  const p = policyOf({ default: "deny" });
  const x = explainPolicy(p, ADMIN, "unknown.example.org");
  assert.equal(x.verdict, "deny");
  assert.equal(x.decidedBy, "default");
  assert.ok(x.steps.some((s) => s.stage === "token-scope" && s.detail.includes("admin token")));
  assert.equal(x.agreesWithEvaluate, null);
});

test("explain: trace agrees with evaluate across a policy matrix", () => {
  const p = policyOf({
    default: "deny",
    deny: ["bank.com"],
    allow: ["allowed.com"],
    routes: [{ pattern: "admin.github.com", paths: ["*"], verdict: "deny" }],
    tokens: [{ name: "ci", tokenHash: hashToken("ci-token"), domains: ["github.com"] }],
  });
  const cases: Array<[string, string, ExplainCtx]> = [
    ["bank.com", "/", ADMIN],
    ["admin.github.com", "/x", ADMIN],
    ["allowed.com", "/", ADMIN],
    ["unknown.org", "/", ADMIN],
    ["github.com", "/", { token: "ci-token", isAdmin: false }],
    ["gitlab.com", "/", { token: "ci-token", isAdmin: false }],
    ["bank.com", "/", { token: "ci-token", isAdmin: false }],
  ];
  type ExplainCtx = { token: string; isAdmin: boolean };
  for (const [host, path, ctx] of cases) {
    const x = explainPolicy(p, ctx, host, path);
    if (ctx.isAdmin) {
      assert.equal(x.agreesWithEvaluate, null, `${host}${path}: admin trace skips cross-check`);
    } else {
      assert.equal(x.agreesWithEvaluate, true, `${host}${path}: trace=${x.verdict}/${x.reason}`);
    }
  }
});
