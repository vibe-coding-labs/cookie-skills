import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { AuditLog } from "../src/audit.ts";
import {
  createScopedToken,
  effectiveCookieControls,
  loadPolicy,
  savePolicy,
  type Policy,
} from "../src/policy.ts";
import { gateLocalRequest, LocalGateDenied } from "../src/localgate.ts";
import type { CookieGatherer } from "../src/httpproxy.ts";
import type { AuditEvent } from "../src/audit.ts";

const CLI = join(import.meta.dirname, "..", "src", "cli.ts");

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function readAudit(home: string): AuditEvent[] {
  const f = join(home, "audit.log");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as AuditEvent);
}

// Async spawn, not spawnSync: the upstream server lives in THIS process, and
// spawnSync would block the event loop that has to answer the child's request.
function runCli(args: string[], home: string, extraEnv: Record<string, string> = {}): Promise<{ status: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, READ_COOKIES_HOME: home, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "", err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => { clearTimeout(timer); resolve({ status: code ?? -1, out, err }); });
    child.on("error", () => { clearTimeout(timer); resolve({ status: -1, out, err }); });
  });
}

function auditAt(home: string): AuditLog {
  return new AuditLog({ file: join(home, "audit.log"), enabled: true });
}

async function upstream(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`method=${req.method} url=${req.url}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

function writePolicy(home: string, policy: Policy): string {
  const f = join(home, "policy.json");
  savePolicy(policy, f);
  return f;
}

const fakeGather = (n: number): CookieGatherer => async () => ({
  entries: Array.from({ length: n }, (_, i) => ({
    host: "127.0.0.1", name: `c${i}`, value: `v${i}`, path: "/", secure: false, httpOnly: false, expiresAt: null,
  })) as never,
});

// ---------- gate unit behavior ----------

test("gate: deny rule rejects the host and audits policy_deny; allow passes", () => {
  const home = tempDir("rc-gate-home-");
  try {
    writePolicy(home, { version: 1, default: "allow", deny: ["denied.example"], allow: [], tokens: [] });
    const f = join(home, "policy.json");
    assert.throws(
      () => gateLocalRequest({ url: "http://denied.example/x" }, fakeGather(0), { policyFile: f, audit: auditAt(home) }),
      (err: unknown) => err instanceof LocalGateDenied && err.message.includes("explicit deny"),
    );
    const ok = gateLocalRequest({ url: "http://allowed.example/x" }, fakeGather(2), { policyFile: f, audit: auditAt(home) });
    assert.equal(ok.tokenName, null);
    assert.ok(readAudit(home).some((e) => e.event === "policy_deny" && (e.detail ?? "").includes("denied.example")));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("gate: default deny denies; an explicit allow host passes", () => {
  const home = tempDir("rc-gate-home-");
  try {
    const f = writePolicy(home, { version: 1, default: "deny", deny: [], allow: ["allowed.example"], tokens: [] });
    assert.throws(
      () => gateLocalRequest({ url: "http://other.example/x" }, fakeGather(0), { policyFile: f, audit: auditAt(home) }),
      (err: unknown) => err instanceof LocalGateDenied && err.message.includes("default deny"),
    );
    assert.doesNotThrow(() => gateLocalRequest({ url: "http://allowed.example/x" }, fakeGather(0), { policyFile: f, audit: auditAt(home) }));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("gate: adminCanProxy=false refuses an anonymous admin caller", () => {
  const home = tempDir("rc-gate-home-");
  try {
    const f = writePolicy(home, { version: 1, default: "allow", deny: [], allow: [], tokens: [], adminCanProxy: false });
    assert.throws(
      () => gateLocalRequest({ url: "http://allowed.example/x" }, fakeGather(0), { policyFile: f, audit: auditAt(home) }),
      (err: unknown) => err instanceof LocalGateDenied && err.message.includes("adminCanProxy=false"),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("gate: a scoped token is honored by its domain/path scope, and caps cookies", () => {
  const home = tempDir("rc-gate-home-");
  try {
    const base: Policy = { version: 1, default: "allow", deny: [], allow: [], tokens: [] };
    const created = createScopedToken(base, "agentZ", ["api.example"], { paths: ["/api/*"], maxCookies: 2 });
    const f = writePolicy(home, created.policy);
    const tokenFile = join(home, "agent.token");
    writeFileSync(tokenFile, created.token + "\n", { mode: 0o600 });

    // path outside scope → deny
    assert.throws(
      () => gateLocalRequest({ url: "http://api.example/admin" }, fakeGather(0), { policyFile: f, tokenFile, audit: auditAt(home) }),
      (err: unknown) => err instanceof LocalGateDenied && err.message.includes("outside scope"),
    );
    // host outside scope → deny
    assert.throws(
      () => gateLocalRequest({ url: "http://evil.example/api/x" }, fakeGather(0), { policyFile: f, tokenFile, audit: auditAt(home) }),
      (err: unknown) => err instanceof LocalGateDenied,
    );
    // inside scope but 3 candidates > maxCookies=2 → CookieCapError from the gather
    const gate = gateLocalRequest({ url: "http://api.example/api/x" }, fakeGather(3), { policyFile: f, tokenFile, audit: auditAt(home) });
    assert.equal(gate.tokenName, "agentZ");
    return gate.gather(new URL("http://api.example/api/x"), { url: "http://api.example/api/x" }).then(
      () => assert.fail("cap should have tripped"),
      (err: unknown) => assert.equal((err as Error).name, "CookieCapError"),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("gate: an exhausted request budget is refused and audited", () => {
  const home = tempDir("rc-gate-home-");
  try {
    const base: Policy = { version: 1, default: "allow", deny: [], allow: [], tokens: [] };
    const created = createScopedToken(base, "agentB", ["api.example"], { maxRequests: 1 });
    const f = writePolicy(home, created.policy);
    const tokenFile = join(home, "agent.token");
    writeFileSync(tokenFile, created.token + "\n", { mode: 0o600 });
    const usageFile = join(home, "usage.json");
    gateLocalRequest({ url: "http://api.example/x" }, fakeGather(0), { policyFile: f, tokenFile, usageFile, audit: auditAt(home) });
    assert.throws(
      () => gateLocalRequest({ url: "http://api.example/x" }, fakeGather(0), { policyFile: f, tokenFile, usageFile, audit: auditAt(home) }),
      (err: unknown) => err instanceof LocalGateDenied && err.event === "budget_exhausted",
    );
    assert.ok(readAudit(home).some((e) => e.event === "budget_exhausted"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("gate: no policy file keeps the historical allow-all local CLI", () => {
  const home = tempDir("rc-gate-home-");
  try {
    const f = join(home, "policy.json");
    assert.ok(!existsSync(f));
    const gate = gateLocalRequest({ url: "http://anything.example/x" }, fakeGather(1), { policyFile: f, audit: auditAt(home) });
    assert.equal(gate.tokenFp, "local-cli");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------- CLI end-to-end ----------

test("cli send: default=deny refuses injection and exits 2", () => {
  const home = tempDir("rc-gate-home-");
  const up = { url: "" } as { url: string };
  return upstream().then(async (u) => {
    try {
      up.url = u.url;
      writePolicy(home, { version: 1, default: "deny", deny: [], allow: [], tokens: [] });
      const r = await runCli(["send", "--url", `${u.url}/echo`], home);
      assert.equal(r.status, 2, `usage error exit; got ${r.status}: ${r.err}`);
      assert.ok(r.err.includes("policy denied"), "the reason is shown");
      assert.ok(readAudit(home).some((e) => e.event === "policy_deny" && (e.detail ?? "").includes("default deny")));
    } finally {
      await u.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

test("cli send: an explicitly allowed host still works under default=deny", () => {
  const home = tempDir("rc-gate-home-");
  return upstream().then(async (u) => {
    try {
      writePolicy(home, { version: 1, default: "deny", deny: [], allow: ["127.0.0.1"], tokens: [] });
      const r = await runCli(["send", "--url", `${u.url}/echo`], home);
      assert.ok(r.status === 0 || r.status === 1, `allowed host runs; got ${r.status}: ${r.err}`);
      assert.ok(!r.err.includes("policy denied"));
      const reqs = readAudit(home).filter((e) => e.event === "request");
      assert.equal(reqs.length, 1);
      assert.equal(reqs[0]?.tokenFp, "local-cli", "anonymous admin is labelled");
    } finally {
      await u.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

test("cli check: a denied host exits 2 with the policy reason", () => {
  const home = tempDir("rc-gate-home-");
  return upstream().then(async (u) => {
    try {
      writePolicy(home, { version: 1, default: "deny", deny: [], allow: [], tokens: [] });
      const r = await runCli(["check", "--url", `${u.url}/echo`], home);
      assert.equal(r.status, 2, `got ${r.status}: ${r.err}`);
      assert.ok(r.err.includes("policy denied"));
    } finally {
      await u.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

test("cli send: a scoped token file drives the verdict and is named in the audit", () => {
  const home = tempDir("rc-gate-home-");
  return upstream().then(async (u) => {
    try {
      const host = new URL(u.url).hostname;
      const created = createScopedToken(
        { version: 1, default: "deny", deny: [], allow: [], tokens: [] },
        "cliAgent",
        [host],
        { maxCookies: 1 },
      );
      const f = writePolicy(home, created.policy);
      const tokenFile = join(home, "cliAgent.token");
      writeFileSync(tokenFile, created.token + "\n", { mode: 0o600 });
      const r = await runCli(["send", "--url", `${u.url}/echo`], home, { READ_COOKIES_TOKEN_FILE: tokenFile });
      assert.ok(r.status === 0 || r.status === 1, `scoped token passes; got ${r.status}: ${r.err}`);
      const reqs = readAudit(home).filter((e) => e.event === "request");
      assert.equal(reqs.length, 1);
      assert.equal(reqs[0]?.tokenName, "cliAgent", "token identity is recorded");
      assert.notEqual(reqs[0]?.tokenFp, "local-cli", "fingerprint is the token's");
      assert.ok(String(f).endsWith("policy.json"));
    } finally {
      await u.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
