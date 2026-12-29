import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeFileSync } from "node:fs";
import { startServer, defaultTokenFile } from "../src/server.ts";
import { AuditLog } from "../src/audit.ts";
import type { CookieEntry } from "../src/types.ts";

const TOKEN = "test-token-0123456789abcdef";

function entry(host: string, name = "sid"): CookieEntry {
  return {
    browser: "chrome",
    profile: "Default",
    host,
    name,
    value: `SECRET-${host}-${name}`,
    path: "/",
    secure: false,
    httpOnly: true,
    sameSite: "lax",
    createdAt: null,
    expiresAt: null,
    session: true,
  };
}

/**
 * Fake gatherer mimicking the real one: hands out candidates unfiltered —
 * executeProxiedRequest must do the final host scoping itself. Both hosts are
 * loopback-resolvable so requests actually reach the local upstream.
 */
const fakeGatherer = async () => ({
  entries: [entry("127.0.0.1"), entry("localhost")],
});

interface UpstreamHandle {
  port: number;
  lastCookie: () => string | undefined;
  close: () => Promise<void>;
}

async function startUpstream(): Promise<UpstreamHandle> {
  let last: string | undefined;
  const upstream = createServer((req, res) => {
    last = req.headers.cookie;
    res.writeHead(200, { "content-type": "application/json", "set-cookie": "tracker=1; Path=/" });
    res.end('{"upstream":true}');
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as { port: number }).port;
  return {
    port,
    lastCookie: () => last,
    close: () =>
      new Promise<void>((resolve) => {
        upstream.closeAllConnections();
        upstream.close(() => resolve());
      }),
  };
}

test("server: auth, cookie-scoped proxy and count endpoints", async () => {
  const dir = mkdtempSync(join(tmpdir(), "read-cookies-server-"));
  const tokenFile = join(dir, "token");
  const upstream = await startUpstream();
  const server = await startServer({ port: 0, tokenFile, token: TOKEN, gather: fakeGatherer });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    // Readiness probe: no auth.
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal(((await health.json()) as { ok: boolean }).ok, true);

    // Missing token -> 401.
    const unauthorized = await fetch(`${base}/v1/request`, { method: "POST", body: '{"url":"http://x/"}' });
    assert.equal(unauthorized.status, 401);

    // Wrong token -> 401.
    const wrong = await fetch(`${base}/v1/request`, {
      method: "POST",
      headers: { authorization: "Bearer wrong-wrong-wrong" },
      body: '{"url":"http://x/"}',
    });
    assert.equal(wrong.status, 401);

    // Proxied request: cookie injected upstream, never in the response.
    const api = await fetch(`${base}/v1/request`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${upstream.port}/path`, browser: "all" }),
    });
    assert.equal(api.status, 200);
    const payload = (await api.json()) as { status: number; cookiesInjected: unknown[]; setCookieCount: number; body: string | null };
    assert.equal(payload.status, 200);
    assert.equal(upstream.lastCookie(), "sid=SECRET-127.0.0.1-sid", "host-scoped cookie injected");
    assert.equal(payload.cookiesInjected.length, 1);
    assert.equal(payload.setCookieCount, 1);
    assert.ok(!JSON.stringify(payload).includes("SECRET"), "no cookie values anywhere in the API response");

    // Different loopback hostname: only the localhost cookie matches; the
    // host-only 127.0.0.1 cookie must NOT leak across.
    const other = await fetch(`${base}/v1/request`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ url: `http://localhost:${upstream.port}/path2`, browser: "all" }),
    });
    const otherPayload = (await other.json()) as { cookiesInjected: { host: string }[] };
    assert.equal(upstream.lastCookie(), "sid=SECRET-localhost-sid", "only the matching host cookie injected");
    assert.deepEqual(otherPayload.cookiesInjected.map((c) => c.host), ["localhost"], "host-only cookies stay host-scoped");

    // Count endpoint: numbers only.
    const count = await fetch(`${base}/v1/cookies/count`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ browser: "chrome" }),
    });
    assert.equal(count.status, 200);
    const counted = (await count.json()) as { total: number; browsers: { browser: string; count: number }[] };
    assert.ok(Number.isInteger(counted.total));
    assert.ok(Array.isArray(counted.browsers));

    // Unknown route -> 404; invalid JSON -> 400.
    assert.equal((await fetch(`${base}/nope`, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 404);
    const bad = await fetch(`${base}/v1/request`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
      body: "not-json",
    });
    assert.equal(bad.status, 400);
  } finally {
    await upstream.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("default token file path is resolved at call time, not frozen at import", () => {
  // Regression: the path used to be a module-load constant and READ_COOKIES_HOME
  // (set by the test harness / CI after import) could not reach it.
  delete process.env.READ_COOKIES_HOME;
  assert.ok(defaultTokenFile().includes(".read-cookies"));
  process.env.READ_COOKIES_HOME = "/tmp/rc-home-probe";
  assert.equal(defaultTokenFile(), "/tmp/rc-home-probe/token");
});

test("server: scoped tokens, domain policy, audit and check endpoint", async () => {
  const upstream2 = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ user: "octocat", fresh_token: "RESPONSE_SECRET" }));
  });
  await new Promise<void>((r) => upstream2.listen(0, "127.0.0.1", r));
  const upPort = (upstream2.address() as { port: number }).port;

  const dir = mkdtempSync(join(tmpdir(), "rc-policy-"));
  const policyFile = join(dir, "policy.json");
  // allow-loopback for upstream; scoped token for ci
  const crypto = await import("node:crypto");
  const scopedToken = "rct_" + crypto.randomBytes(18).toString("base64url");
  writeFileSync(policyFile, JSON.stringify({
    version: 1,
    default: "allow",
    deny: [],
    allow: [],
    tokens: [{ name: "ci", tokenHash: crypto.createHash("sha256").update(scopedToken).digest("hex"), domains: ["127.0.0.1"] }],
  }));

  const server = await startServer({
    port: 0, token: TOKEN, policyFile, gather: fakeGatherer,
    audit: new AuditLog({ file: join(dir, "audit.log") }),
  });
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: string, tok: string): Promise<{ status: number; body: string }> =>
    fetch(base + path, { method: "POST", headers: { authorization: `Bearer ${tok}` }, body }).then(async (r) => ({ status: r.status, body: await r.text() }));

  try {
    // scoped token allowed on its domain; check endpoint returns tri-state + redacted body
    const chk = await post("/v1/check", JSON.stringify({ url: `http://127.0.0.1:${upPort}/probe`, indicators: ["octocat"] }), scopedToken);
    const chkBody = JSON.parse(chk.body) as { loggedIn: boolean | null; body?: string };
    assert.equal(chk.status, 200);
    assert.equal(chkBody.loggedIn, true);
    assert.equal(chkBody.body, undefined, "check must not carry response bodies");
    assert.ok(!chk.body.includes("RESPONSE_SECRET"), "no upstream body values leak through check");

    // out-of-scope domain -> 403
    const deny = await post("/v1/request", JSON.stringify({ url: "http://other.host.test/x" }), scopedToken);
    assert.equal(deny.status, 403);
    assert.ok(deny.body.includes("policy denied"));

    // scoped count without domain -> 403
    const noDom = await post("/v1/cookies/count", JSON.stringify({ browser: "chrome" }), scopedToken);
    assert.equal(noDom.status, 403);

    // unknown token -> 401
    const unknown = await post("/v1/cookies/count", JSON.stringify({ browser: "chrome" }), "rct_unknown");
    assert.equal(unknown.status, 401);

    // policy default-deny: admin blocked on non-allowlisted host, allowed on allowlisted
    const strictFile = join(dir, "strict.json");
    writeFileSync(strictFile, JSON.stringify({ version: 1, default: "deny", deny: [], allow: ["127.0.0.1"], tokens: [] }));
    const strict = await startServer({ port: 0, token: TOKEN, policyFile: strictFile, gather: fakeGatherer, disableAudit: true });
    try {
      const blocked = await strictFetch(strict.port, "http://blocked.test/x");
      assert.equal(blocked, 403);
      const allowed = await strictFetch(strict.port, `http://127.0.0.1:${upPort}/y`);
      assert.equal(allowed, 200);
    } finally {
      await strict.close();
    }
  } finally {
    upstream2.closeAllConnections();
    upstream2.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function strictFetch(port: number, url: string): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${port}/v1/request`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ url }),
  });
  await res.text();
  return res.status;
}
