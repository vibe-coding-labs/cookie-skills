import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startServer } from "../src/server.ts";
import { AuditLog } from "../src/audit.ts";
import { hashToken, savePolicy, type Policy } from "../src/policy.ts";

const ADMIN = "admin-token-batch8-0123456789";
const SCOPED = "scoped-token-batch8-0123456789";
const emptyGatherer = async () => ({ entries: [] });

interface TestServer {
  base: string;
  close: () => Promise<void>;
  audit: AuditLog;
  dir: string;
}

async function spawnServer(policyPatch: Partial<Policy> = {}): Promise<TestServer> {
  const dir = mkdtempSync(join(tmpdir(), "rc-batch8-srv-"));
  const policyFile = join(dir, "policy.json");
  const policy: Policy = {
    version: 1, default: "allow", deny: [], allow: [],
    tokens: [{ name: "ci", tokenHash: hashToken(SCOPED), domains: ["github.com"] }],
    ...policyPatch,
  };
  savePolicy(policy, policyFile);
  const audit = new AuditLog({ file: join(dir, "audit.log"), enabled: true, maxBytes: 50 << 20 });
  const server = await startServer({ port: 0, token: ADMIN, policyFile, audit, gather: emptyGatherer });
  return {
    base: `http://127.0.0.1:${server.port}`,
    close: server.close,
    audit,
    dir,
  };
}

const adminGet = (base: string, path: string): Promise<Response> =>
  fetch(`${base}${path}`, { headers: { authorization: `Bearer ${ADMIN}` } });

const scopedGet = (base: string, path: string): Promise<Response> =>
  fetch(`${base}${path}`, { headers: { authorization: `Bearer ${SCOPED}` } });

test("server: GET /v1/audit/query filters, 403s scoped tokens and 401s strangers", async () => {
  const s = await spawnServer();
  try {
    // seed events through the running server's audit sink
    s.audit.write({ event: "request", host: "api.github.com", method: "GET", status: 200, redactions: 1 });
    s.audit.write({ event: "request", host: "api.github.com", method: "POST", status: 502, detail: "upstream refused" });
    s.audit.write({ event: "request", host: "other.com", method: "GET", status: 200 });

    const noAuth = await fetch(`${s.base}/v1/audit/query`);
    assert.equal(noAuth.status, 401);

    const scoped = await scopedGet(s.base, "/v1/audit/query?host=api.github.com");
    assert.equal(scoped.status, 403, "cross-token introspection is exactly what scope rules deny");

    const all = await adminGet(s.base, "/v1/audit/query");
    assert.equal(all.status, 200);
    const allBody = await all.json() as { count: number; events: Array<{ host?: string }> };
    assert.ok(allBody.count >= 3, "no filter returns everything");

    const filtered = await adminGet(s.base, "/v1/audit/query?host=api.github.com&statusClass=5xx");
    assert.equal(filtered.status, 200);
    const filteredBody = await filtered.json() as { count: number; events: Array<{ status?: number }> };
    assert.equal(filteredBody.count, 1);
    assert.equal(filteredBody.events[0]?.status, 502);

    const bad = await adminGet(s.base, "/v1/audit/query?statusMin=abc");
    assert.equal(bad.status, 400, "non-numeric bounds are a clean 400");
  } finally {
    await s.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("server: GET /v1/audit/report returns the full report JSON to admin only", async () => {
  const s = await spawnServer();
  try {
    s.audit.write({ event: "request", host: "api.github.com", method: "GET", status: 200, redactions: 2 });
    assert.equal((await scopedGet(s.base, "/v1/audit/report")).status, 403);
    const res = await adminGet(s.base, "/v1/audit/report?host=api.github.com");
    assert.equal(res.status, 200);
    const body = await res.json() as { totals: { events: number; redactions: number }; filter: { host?: string } };
    assert.equal(body.totals.events, 1);
    assert.equal(body.totals.redactions, 2);
    assert.equal(body.filter.host, "api.github.com");
  } finally {
    await s.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("server: POST /v1/policy/explain traces decisions, admin only", async () => {
  const s = await spawnServer({ default: "deny", deny: ["bank.com"] });
  try {
    const explain = async (body: unknown, auth = ADMIN): Promise<Response> =>
      fetch(`${s.base}/v1/policy/explain`, {
        method: "POST",
        headers: { authorization: `Bearer ${auth}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    assert.equal((await explain({ host: "bank.com" }, SCOPED)).status, 403);

    const missing = await explain({});
    assert.equal(missing.status, 400, "host is required");

    const unknownToken = await explain({ host: "github.com", tokenName: "nope" });
    assert.equal(unknownToken.status, 404, "unknown token name is a 404");

    const deny = await explain({ host: "bank.com" }) as unknown as Response;
    assert.equal(deny.status, 200);
    const denyBody = await deny.json() as { verdict: string; decidedBy: string; agreesWithEvaluate: boolean | null };
    assert.equal(denyBody.verdict, "deny");
    assert.equal(denyBody.decidedBy, "deny-rules");
    assert.equal(denyBody.agreesWithEvaluate, true, "unknown-caller simulation is verifiable via evaluate");

    const byName = await explain({ host: "github.com", tokenName: "ci" });
    const byNameBody = await byName.json() as { verdict: string; tokenName: string | null; agreesWithEvaluate: boolean | null };
    assert.equal(byNameBody.verdict, "allow", "scoped token inside its domain");
    assert.equal(byNameBody.tokenName, "ci");
    assert.equal(byNameBody.agreesWithEvaluate, null, "by-name trace cannot cross-check evaluate");

    const asAdmin = await explain({ host: "github.com", asAdmin: true });
    const asAdminBody = await asAdmin.json() as { verdict: string; decidedBy: string };
    assert.equal(asAdminBody.verdict, "deny", "admin bypasses token scope, not the policy default");
    assert.equal(asAdminBody.decidedBy, "default");
  } finally {
    await s.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});
