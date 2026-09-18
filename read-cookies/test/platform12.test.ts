import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { requestAuthorization, approveAuthorization } from "../src/authorize.ts";
import { startServer } from "../src/server.ts";
import type { AuditEvent } from "../src/audit.ts";

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "rc-batch12-"));
}

function readAudit(home: string): AuditEvent[] {
  const f = join(home, "audit.log");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as AuditEvent);
}

const CLI = join(import.meta.dirname, "..", "src", "cli.ts");

async function runCli(args: string[], home: string): Promise<{ status: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, READ_COOKIES_HOME: home },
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

// fixture upstream echoing 200 for anything
async function upstream(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`method=${req.method} url=${req.url}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

test("authorize: the REQUEST itself is audited (agent, domains, code) even before any grant", () => {
  const home = tempHome();
  try {
    const r = requestAuthorization("audit-agent", ["github.com", "api.github.com"], home);
    const events = readAudit(home).filter((e) => e.event === "authorize_request");
    assert.equal(events.length, 1, "exactly one request event");
    const detail = events[0]?.detail ?? "";
    assert.ok(detail.includes("agent=audit-agent"), "agent name recorded");
    assert.ok(detail.includes("github.com"), "domains recorded");
    assert.ok(detail.includes(`code=${r.code}`), "request code recorded for correlation");
    // grant + revoke remain audited alongside
    approveAuthorization("audit-agent", { days: 1, domains: ["github.com"] }, home);
    const kinds = readAudit(home).map((e) => e.event);
    assert.ok(kinds.includes("authorize_grant"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("cli cookies: every read is audited (count-only path, values never logged)", async () => {
  const home = tempHome();
  try {
    const r = await runCli(["cookies", "--browser", "chrome", "--domain", "github.com", "--count"], home);
    assert.equal(r.status, 0, r.err);
    const reads = readAudit(home).filter((e) => e.event === "cookie_read");
    assert.equal(reads.length, 1, "exactly one cookie_read event");
    assert.ok(reads[0]?.detail?.includes("browser=chrome"));
    assert.ok(reads[0]?.detail?.includes("github.com"));
    assert.ok(reads[0]?.detail?.includes("countOnly=true"));
    assert.ok(!JSON.stringify(reads).includes("user_session"), "no cookie names in the audit entry");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("cli send: every proxied request is audited like the daemon path", async () => {
  const home = tempHome();
  const up = await upstream();
  try {
    const r = await runCli(["send", "--url", `${up.url}/echo`], home);
    assert.ok(r.status === 0 || r.status === 1, `send exits on http status, got ${r.status}`);
    const reqs = readAudit(home).filter((e) => e.event === "request");
    assert.equal(reqs.length, 1, "exactly one request event (not only for scrub=off)");
    assert.equal(reqs[0]?.host, "127.0.0.1");
    assert.equal(reqs[0]?.method, "GET");
    assert.equal(reqs[0]?.status, 200);
    assert.equal(reqs[0]?.tokenFp, "local-cli", "local CLI reads are marked as such");
    assert.equal(reqs[0]?.path, "/echo", "path is recorded (query stripped by the audit layer)");
    assert.ok(!JSON.stringify(reqs).includes("http://127.0.0.1"), "the full URL is never stored verbatim");
  } finally {
    await up.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("cli check: every session check is audited", async () => {
  const home = tempHome();
  const up = await upstream();
  try {
    const r = await runCli(["check", "--url", `${up.url}/echo`], home);
    assert.ok(r.status === 0 || r.status === 1);
    const checks = readAudit(home).filter((e) => e.event === "check");
    assert.equal(checks.length, 1);
    assert.equal(checks[0]?.host, "127.0.0.1");
    assert.ok(checks[0]?.detail?.includes("loggedIn="), "tri-state result recorded");
  } finally {
    await up.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("daemon: cookie count endpoint is audited with the token identity", async () => {
  const home = tempHome();
  try {
    const server = await startServer({
      port: 0,
      token: "admin-token-batch12-01234",
      audit: new (await import("../src/audit.ts")).AuditLog({ file: join(home, "audit.log"), enabled: true }),
      gather: async () => ({ entries: [] }),
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/v1/cookies/count`, {
        method: "POST",
        headers: { authorization: `Bearer admin-token-batch12-01234`, "content-type": "application/json" },
        body: JSON.stringify({ browser: "chrome", domain: "github.com" }),
      });
      assert.equal(res.status, 200);
      const counts = readAudit(home).filter((e) => e.event === "count");
      assert.equal(counts.length, 1);
      assert.equal(counts[0]?.host, "github.com", "counted domain recorded");
      assert.equal(typeof counts[0]?.cookieCount, "number");
    } finally {
      await server.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
