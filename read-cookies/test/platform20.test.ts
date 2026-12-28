/**
 * T1 — org-level scrub enforcement (`policy scrub-required`).
 *
 * The opt-out from response scrubbing (`scrubSecrets:false` / `--no-scrub`)
 * hands the agent a byte-faithful response, which on an echo/debug endpoint
 * carries the very cookie value we injected. Auditing that opt-out is fine
 * for a person; an org that wants "the agent can use cookies but never see
 * them" needs an actual refusal. With `scrubRequired=true` every entry point
 * (daemon /v1/request, CLI send, MCP cookies_proxy_request) refuses with the
 * same sentence; with the default (false) the old behavior stays intact.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { startServer, DEFAULT_TOKEN_FILE } from "../src/server.ts";
import { dispatchTool, type McpContext } from "../src/mcp.ts";
import { AuditLog } from "../src/audit.ts";
import { normalizePolicy, savePolicy, type Policy } from "../src/policy.ts";
import type { CookieGatherer } from "../src/httpproxy.ts";
import type { CookieEntry } from "../src/types.ts";
import type { AuditEvent } from "../src/audit.ts";

const CLI = join(import.meta.dirname, "..", "src", "cli.ts");
const SECRET = "SECRET-cookie-value-20"; // ≥ MIN_SECRET_LEN so scrubbing applies

function entry(host = "127.0.0.1", value = SECRET): CookieEntry {
  return {
    browser: "chrome",
    profile: "Default",
    host,
    name: "sid",
    value,
    path: "/",
    secure: false,
    httpOnly: true,
    sameSite: "lax",
    createdAt: null,
    expiresAt: null,
    session: true,
  };
}

const fakeGather =
  (entries: CookieEntry[]): CookieGatherer =>
  async () => ({ entries });

/** Echo upstream: reflects Cookie + Authorization, like a debug endpoint. */
async function echoUpstream(): Promise<{ url: string; echo: () => string; close: () => Promise<void> }> {
  let last = "";
  const server = createServer((req, res) => {
    last = `cookie=${req.headers.cookie ?? ""} auth=${req.headers.authorization ?? ""}`;
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`echoed ${last}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    echo: () => last,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "rc-scrub-"));
}

function writePolicy(home: string, policy: Policy): string {
  const f = join(home, "policy.json");
  savePolicy(policy, f);
  return f;
}

function readAudit(home: string): AuditEvent[] {
  const f = join(home, "audit.log");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as AuditEvent);
}

function runCli(args: string[], home: string): Promise<{ status: number; out: string; err: string }> {
  // Empty-string env vars are NOT the same as unset (policyFile() uses ??),
  // so drop any inherited overrides and let the workspace layout resolve.
  const env: NodeJS.ProcessEnv = { ...process.env, READ_COOKIES_HOME: home };
  delete env.READ_COOKIES_POLICY_FILE;
  delete env.READ_COOKIES_TOKEN_FILE;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env,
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

const deniedPhrases = ["scrubbing is mandatory", "policy scrub-required off"];

function assertDenialText(text: string, where: string): void {
  for (const phrase of deniedPhrases) {
    assert.ok(text.includes(phrase), `${where} must explain the denial (${phrase}); got: ${text}`);
  }
}

// ---------- #1 daemon + CLI ----------

test("daemon: scrubRequired=true refuses scrubSecrets:false with an explainable 403 and audits the denial", async () => {
  const home = tempHome();
  const up = await echoUpstream();
  const server = await startServer({
    port: 0, token: "daemon-scrub-token-0123456789", tokenFile: join(home, "token"),
    policyFile: writePolicy(home, { ...normalizePolicy({ default: "allow" }), scrubRequired: true }),
    gather: fakeGather([entry()]),
    audit: new AuditLog({ file: join(home, "audit.log"), enabled: true }),
  });
  const base = `http://127.0.0.1:${server.port}`;
  const headers = { authorization: "Bearer daemon-scrub-token-0123456789", "content-type": "application/json" };
  try {
    const denied = await fetch(`${base}/v1/request`, {
      method: "POST", headers,
      body: JSON.stringify({ url: `${up.url}/echo`, browser: "all", scrubSecrets: false }),
    });
    assert.equal(denied.status, 403, "the byte-faithful opt-out is refused");
    const payload = (await denied.json()) as { error: string };
    assertDenialText(payload.error, "daemon 403 body");
    assert.equal(up.echo(), "", "no request reached the target once the policy denied it");

    const audit = readAudit(home);
    const denial = audit.find((e) => e.event === "policy_deny");
    assert.ok(denial, "denial is audited");
    assert.ok((denial?.detail ?? "").includes("scrubRequired=true"), `audit names the switch: ${denial?.detail}`);
    assert.ok((denial?.detail ?? "").includes("scrub=off"), "audit names what was refused");

    // Control: the same policy + same request WITHOUT the opt-out succeeds,
    // and the echoed cookie value comes back scrubbed — the way to comply.
    const allowed = await fetch(`${base}/v1/request`, {
      method: "POST", headers,
      body: JSON.stringify({ url: `${up.url}/echo`, browser: "all" }),
    });
    assert.equal(allowed.status, 200);
    const echoed = (await allowed.json()) as { body: string | null };
    assert.ok(String(echoed.body).includes("[REDACTED:cookie-value]"), "cookie value scrubbed in the response");
    assert.ok(!String(echoed.body).includes(SECRET), "plaintext cookie value never reaches the caller");
    assert.ok(up.echo().includes(SECRET), "the target did receive the cookie (injection still works)");
  } finally {
    await server.close();
    await up.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("cli send: scrubRequired=true refuses --no-scrub with exit 2 and the same sentence", async () => {
  const home = tempHome();
  const up = await echoUpstream();
  try {
    writePolicy(home, { ...normalizePolicy({ default: "allow" }), scrubRequired: true });
    const denied = await runCli(["send", "--url", `${up.url}/echo`, "--no-scrub"], home);
    assert.equal(denied.status, 2, `usage error exit; got ${denied.status}: ${denied.err}`);
    assertDenialText(denied.err, "cli stderr");
    assert.equal(up.echo(), "", "denied before any request is made");
    assert.ok(readAudit(home).some((e) => e.event === "policy_deny" && (e.detail ?? "").includes("scrub=off")), "denial is audited");

    // Control: without the opt-out the same command is not refused by the
    // scrub policy (exit is the target's status, not a usage error).
    const plain = await runCli(["send", "--url", `${up.url}/echo`], home);
    assert.notEqual(plain.status, 2, `no usage error without --no-scrub: ${plain.err}`);
    assert.ok(!plain.err.includes("scrubRequired"), `not refused: ${plain.err}`);
  } finally {
    await up.close();
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------- #2 MCP ----------

test("MCP: scrubRequired=true rejects cookies_proxy_request carrying scrubSecrets:false", async () => {
  const up = await echoUpstream();
  const ctx: McpContext = {
    policy: normalizePolicy({ default: "allow", scrubRequired: true }),
    audit: new AuditLog({ enabled: false }),
    gather: fakeGather([entry()]),
  };
  try {
    await assert.rejects(
      dispatchTool("cookies_proxy_request", { url: `${up.url}/echo`, scrubSecrets: false }, ctx),
      (err: Error) => err.message.includes("scrubbing is mandatory") && err.message.includes("policy scrub-required off"),
      "MCP denial carries the same explanation",
    );
    assert.equal(up.echo(), "", "no HTTP request is made once the policy denies");

    const ok = (await dispatchTool("cookies_proxy_request", { url: `${up.url}/echo`, browser: "all" }, ctx)) as { body: string | null };
    assert.ok(String(ok.body).includes("[REDACTED:cookie-value]"), "the scrubbed response is the way to comply");
    assert.ok(!String(ok.body).includes(SECRET), "cookie value never reaches the MCP caller");
  } finally {
    await up.close();
  }
});

// ---------- #3 default off keeps the old behavior ----------

test("default (scrubRequired=false): --no-scrub still works and is audited as scrub=off", async () => {
  const home = tempHome();
  const up = await echoUpstream();
  try {
    writePolicy(home, normalizePolicy({ default: "allow" }));
    const r = await runCli(["send", "--url", `${up.url}/echo`, "--no-scrub"], home);
    assert.notEqual(r.status, 2, `the opt-out stays available; got ${r.status}: ${r.err}`);
    assert.ok(!r.err.includes("scrubRequired"), "no org-level denial");
    assert.ok(up.echo().startsWith("cookie="), "the byte-faithful request reached the target");
    const req = readAudit(home).find((e) => e.event === "request");
    assert.equal(req?.detail, "scrub=off", "the opt-out is still audited as scrub=off");
  } finally {
    await up.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("default (scrubRequired=false): daemon serves the byte-faithful response and audits scrub=off", async () => {
  const home = tempHome();
  const up = await echoUpstream();
  const server = await startServer({
    port: 0, token: "daemon-nosrcub-token-0123456789", tokenFile: join(home, "token2"),
    policyFile: writePolicy(home, normalizePolicy({ default: "allow" })),
    gather: fakeGather([entry()]),
    audit: new AuditLog({ file: join(home, "audit.log"), enabled: true }),
  });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${base}/v1/request`, {
      method: "POST",
      headers: { authorization: "Bearer daemon-nosrcub-token-0123456789", "content-type": "application/json" },
      body: JSON.stringify({ url: `${up.url}/echo`, browser: "all", scrubSecrets: false }),
    });
    assert.equal(res.status, 200, "the opt-out is allowed by default");
    const payload = (await res.json()) as { body: string | null };
    assert.ok(String(payload.body).includes(SECRET), "byte-faithful body (the opt-out's whole point)");
    const req = readAudit(home).find((e) => e.event === "request");
    assert.equal(req?.detail, "scrub=off", "the opt-out is audited");
  } finally {
    await server.close();
    await up.close();
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------- #4 policy show / scrub-required on|off ----------

test("policy: show prints scrubRequired; scrub-required on|off flips and persists it, with an audit entry", async () => {
  const home = tempHome();

  const shown = await runCli(["policy", "show"], home);
  assert.equal(shown.status, 0, shown.err);
  const parsed = JSON.parse(shown.out) as { scrubRequired: boolean };
  assert.equal(parsed.scrubRequired, false, "default posture is off");

  const on = await runCli(["policy", "scrub-required", "on"], home);
  assert.equal(on.status, 0, on.err);
  const onFile = JSON.parse(readFileSync(join(home, "policy.json"), "utf8")) as { scrubRequired: boolean };
  assert.equal(onFile.scrubRequired, true, "persisted on disk");
  assert.ok(readAudit(home).some((e) => e.event === "policy_change" && e.detail === "scrub-required on"), "switch is audited");

  const shownOn = JSON.parse((await runCli(["policy", "show"], home)).out) as { scrubRequired: boolean };
  assert.equal(shownOn.scrubRequired, true, "show reflects the persisted value");

  const off = await runCli(["policy", "scrub-required", "off"], home);
  assert.equal(off.status, 0, off.err);
  const offFile = JSON.parse(readFileSync(join(home, "policy.json"), "utf8")) as { scrubRequired: boolean };
  assert.equal(offFile.scrubRequired, false);

  const bad = await runCli(["policy", "scrub-required", "maybe"], home);
  assert.equal(bad.status, 2, "only on|off is accepted");
  assert.ok(bad.err.includes("scrub-required expects"), bad.err);

  const valid = await runCli(["policy", "validate"], home);
  assert.equal(valid.status, 0, `a scrubRequired policy is valid: ${valid.out}`);
  assert.ok(readAudit(home).some((e) => e.event === "policy_change" && e.detail === "scrub-required off"));
});

// ---------- #5 alert sensitivity: shorter values and unrelated cookies ----------

test("scrubRequired compares exactly: a non-false scrubSecrets value is not the opt-out", async () => {
  const up = await echoUpstream();
  const ctx: McpContext = {
    policy: normalizePolicy({ default: "allow", scrubRequired: true }),
    audit: new AuditLog({ enabled: false }),
    gather: fakeGather([entry()]),
  };
  try {
    const ok = (await dispatchTool("cookies_proxy_request", { url: `${up.url}/echo`, scrubSecrets: true }, ctx)) as { status: number };
    assert.equal(ok.status, 200, "absent/false only — anything else is not treated as an opt-out");
  } finally {
    await up.close();
  }
});

// ---------- regression: an empty policy path is never a real file ----------

test("policy: an empty READ_COOKIES_POLICY_FILE means unset, not a stray .tmp in the cwd", async () => {
  const home = tempHome();
  try {
    const r = await new Promise<{ status: number; err: string; out: string }>((resolve) => {
      const child = spawn(process.execPath, [CLI, "policy", "scrub-required", "on"], {
        env: { ...process.env, READ_COOKIES_HOME: home, READ_COOKIES_POLICY_FILE: "" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "", err = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      child.on("close", (code) => resolve({ status: code ?? -1, out, err }));
    });
    assert.equal(r.status, 0, r.err);
    assert.equal(JSON.parse(readFileSync(join(home, "policy.json"), "utf8")).scrubRequired, true, "written to the workspace policy");
    assert.ok(!existsSync(join(import.meta.dirname, "..", ".tmp")), "no stray policy temp file next to the source");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
