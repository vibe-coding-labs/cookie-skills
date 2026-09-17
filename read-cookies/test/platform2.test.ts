import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AuditLog } from "../src/audit.ts";
import { chargeUsage, createScopedToken, evaluate, hashToken, loadPolicy, parseDuration, rotateScopedToken, savePolicy, validatePolicy } from "../src/policy.ts";
import { decodeBody, executeProxiedRequest, headersForHop, isProtocolDowngrade, isProtocolDowngradeSafe, validateHeaderValue } from "../src/httpproxy.ts";
import { SecretScrubber } from "../src/redact.ts";
import { startServer } from "../src/server.ts";

const ADMIN = "admin-token-0123456789abcdef";

// ---------- audit tamper-evidence ----------

test("audit hash chain verifies intact logs and detects tampering", () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-chain-"));
  const file = join(dir, "audit.log");
  try {
    const log = new AuditLog({ file, enabled: true });
    log.write({ event: "request", host: "a.example", status: 200 });
    log.write({ event: "request", host: "b.example", status: 200 });
    log.write({ event: "policy_deny", host: "c.example" });
    const ok = log.verify();
    assert.equal(ok.ok, true, "freshly written chain must verify");
    assert.equal(ok.checked, 3);

    // Tamper: rewrite the middle record in place.
    const lines = readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
    const middle = JSON.parse(lines[1] ?? "{}") as Record<string, unknown>;
    middle.status = 599; // attacker edits history
    lines[1] = JSON.stringify(middle);
    writeFileSync(file, lines.join("\n") + "\n");
    const tampered = new AuditLog({ file, enabled: true }).verify();
    assert.equal(tampered.ok, false, "modified record must break the chain");
    assert.equal(tampered.firstBrokenLine, 2);
    assert.ok((tampered.reason ?? "").includes("hash mismatch"));

    // Deletion tamper: drop the last record — the chain itself still matches
    // (truncation is only detectable against an external expectation), but a
    // hole in the middle is always detected.
    const dir2 = mkdtempSync(join(tmpdir(), "audit-chain2-"));
    try {
      const file2 = join(dir2, "audit.log");
      const log2 = new AuditLog({ file: file2, enabled: true });
      log2.write({ event: "a" });
      log2.write({ event: "b" });
      log2.write({ event: "c" });
      const ls = readFileSync(file2, "utf8").split("\n").filter((l) => l !== "");
      delete ls[1]; // remove the middle record entirely
      writeFileSync(file2, ls.filter((l) => l !== undefined).join("\n") + "\n");
      const hole = new AuditLog({ file: file2, enabled: true }).verify();
      assert.equal(hole.ok, false, "a removed middle record must break prev linkage");
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit chain tolerates legacy hash-less records and continues across restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-legacy-"));
  const file = join(dir, "audit.log");
  try {
    const legacy = { ts: "2026-01-01T00:00:00.000Z", event: "request", host: "old.example" };
    writeFileSync(file, JSON.stringify(legacy) + "\n");
    const log = new AuditLog({ file, enabled: true });
    log.write({ event: "request", host: "new.example" }); // separate instance = restart
    const verdict = log.verify();
    assert.equal(verdict.ok, true);
    assert.equal(verdict.legacy, 1);
    assert.equal(verdict.checked, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit query filters by event, host, tokenName and since", () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-query-"));
  try {
    const log = new AuditLog({ file: join(dir, "audit.log"), enabled: true });
    log.write({ event: "request", host: "a.example" });
    log.write({ event: "policy_deny", host: "b.example", tokenName: "ci-bot" });
    log.write({ event: "request", host: "b.example" });
    assert.equal(log.query({ event: "policy_deny" }).length, 1);
    assert.equal(log.query({ host: "b.example" }).length, 2);
    assert.equal(log.query({ tokenName: "ci-bot" }).length, 1);
    assert.equal(log.query({ since: "2099-01-01T00:00:00.000Z" }).length, 0);
    assert.equal(log.query({ limit: 1 }).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- policy v2 ----------

test("expired tokens are denied by evaluation", () => {
  const base = { version: 1 as const, default: "allow" as const, deny: [], allow: [], tokens: [] };
  const { policy, token, entry } = createScopedToken(base, "temp", ["api.example"], { expiresIn: "1h" });
  // still valid -> allowed by scope
  assert.equal(evaluate(policy, token, false, "api.example").verdict, "allow");
  // force expiry into the past
  const expired = {
    ...policy,
    tokens: [{ ...entry, expiresAt: new Date(Date.now() - 60_000).toISOString() }],
  };
  const verdict = evaluate(expired, token, false, "api.example");
  assert.equal(verdict.verdict, "deny");
  assert.ok(verdict.reason.includes("expired"));
});

test("rotateScopedToken revokes the old plaintext and keeps scope", () => {
  const base = { version: 1 as const, default: "allow" as const, deny: [], allow: [], tokens: [] };
  const { policy, token } = createScopedToken(base, "job", ["api.example"], { maxRequests: 10 });
  const rotated = rotateScopedToken(policy, "job");
  assert.notEqual(rotated.token, token);
  const entry = rotated.policy.tokens[0];
  assert.ok(entry !== undefined, "rotated entry must exist");
  assert.equal(hashToken(token) === entry.tokenHash, false, "old hash gone");
  assert.equal(hashToken(rotated.token) === entry.tokenHash, true, "new hash stored");
  assert.equal(entry.domains.join(","), "api.example");
  assert.equal(entry.maxRequests, 10);
  assert.ok((entry.rotatedAt ?? "") !== "");
  assert.throws(() => rotateScopedToken(rotated.policy, "nope"));
});

test("validatePolicy reports structural problems", () => {
  assert.deepEqual(validatePolicy({ version: 1, default: "allow", deny: [], allow: [], tokens: [] }), []);
  const errors = validatePolicy({
    version: 1,
    default: "sometimes",
    deny: [""],
    allow: [],
    tokens: [
      { name: "a", tokenHash: "nothex", domains: [] },
      { name: "a", tokenHash: "b".repeat(64), domains: [] },
      { name: "b", tokenHash: "b".repeat(64), domains: [], maxRequests: -3 },
    ],
  });
  assert.ok(errors.some((e) => e.includes("default")));
  assert.ok(errors.some((e) => e.includes("tokenHash")));
  assert.ok(errors.some((e) => e.includes('duplicate token name "a"')));
  assert.ok(errors.some((e) => e.includes("maxRequests")));
});

test("chargeUsage enforces maxRequests budgets", () => {
  const dir = mkdtempSync(join(tmpdir(), "usage-"));
  const file = join(dir, "usage.json");
  try {
    assert.deepEqual(chargeUsage("h1", 2, file), { allowed: true, count: 1 });
    assert.deepEqual(chargeUsage("h1", 2, file), { allowed: true, count: 2 });
    assert.deepEqual(chargeUsage("h1", 2, file), { allowed: false, count: 2 });
    assert.deepEqual(chargeUsage("no-budget", null, file), { allowed: true, count: 1 });
    assert.deepEqual(chargeUsage("no-budget", null, file), { allowed: true, count: 2 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseDuration accepts compact forms and rejects garbage", () => {
  assert.equal(parseDuration("90m"), 5_400_000);
  assert.equal(parseDuration("12h"), 43_200_000);
  assert.equal(parseDuration("30d"), 2_592_000_000);
  assert.throws(() => parseDuration("soon"));
  assert.throws(() => parseDuration("10x"));
});

// ---------- http hardening ----------

test("header values with CR/LF/NUL are rejected before any byte is sent", () => {
  const spec = { url: "https://x/", headers: { "x-evil": "a\r\nCookie: injected=1" } };
  assert.throws(() => headersForHop(spec as Parameters<typeof headersForHop>[0], new URL("https://x/"), null), /CR\/LF\/NUL/);
  assert.throws(() => validateHeaderValue("x-ok", "a\u0000b"));
  assert.doesNotThrow(() => validateHeaderValue("x-ok", "plain value"));
  assert.doesNotThrow(() => headersForHop({ url: "https://x/" } as Parameters<typeof headersForHop>[0], new URL("https://x/"), null));
});

test("https -> http redirects are flagged as downgrades", () => {
  assert.equal(isProtocolDowngrade(new URL("https://a.com/"), new URL("http://a.com/")), true);
  assert.equal(isProtocolDowngradeSafe("https://a.com/", "http://b.com/"), true);
  assert.equal(isProtocolDowngradeSafe("http://a.com/", "http://b.com/"), false);
  assert.equal(isProtocolDowngrade(new URL("http://a.com/"), new URL("https://b.com/")), false);
});

test("decodeBody honors declared charsets with utf-8 fallback", () => {
  const gbkBytes = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]); // "你好" in GBK
  assert.equal(decodeBody(gbkBytes, "text/plain; charset=gbk"), "你好");
  assert.notEqual(decodeBody(gbkBytes, "text/plain"), "你好"); // utf-8 fallback differs
  assert.equal(decodeBody(gbkBytes, "text/plain; charset=does-not-exist").length > 0, true);
});

test("SecretScrubber.scrubPatterns detects JWT-shaped values when asked", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const s = new SecretScrubber();
  const { text, hits } = s.scrubPatterns(`token=${jwt}; next`);
  assert.equal(hits, 1);
  assert.equal(text.includes(jwt), false);
  assert.equal(text.includes("[REDACTED:jwt-like]"), true);
  // non-JWT lookalikes stay untouched
  const { text: clean } = s.scrubPatterns("jwt.header.payload are just words");
  assert.equal(clean.includes("words"), true);
});

// ---------- daemon: rate limit, budget, concurrency, health ----------

interface Upstream {
  port: number;
  close: () => Promise<void>;
}

async function startUpstream(handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void): Promise<Upstream> {
  const upstream = createServer(handler);
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as { port: number }).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        upstream.closeAllConnections();
        upstream.close(() => resolve());
      }),
  };
}

const emptyGatherer = async () => ({ entries: [] });

test("retries opt-in recovers from transient transport failures on GET", async () => {
  let attempts = 0;
  const upstream = await startUpstream((req, res) => {
    attempts += 1;
    if (attempts < 3) {
      req.socket.destroy(); // transport-level failure, not an HTTP status
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("finally ok");
  });
  try {
    const response = await executeProxiedRequest(
      { url: `http://127.0.0.1:${upstream.port}/flaky`, retries: 3 },
      emptyGatherer,
    );
    assert.equal(response.status, 200);
    assert.equal(response.body, "finally ok");
    assert.equal(attempts, 3);
  } finally {
    await upstream.close();
  }
});

test("server: rate limit returns 429, budget returns 403, health reports counters", async () => {
  const dir = mkdtempSync(join(tmpdir(), "read-cookies-limits-"));
  const upstream = await startUpstream((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  const policyFile = join(dir, "policy.json");
  const usageFile = join(dir, "usage.json");
  process.env.READ_COOKIES_USAGE_FILE = usageFile;
  const base = { version: 1 as const, default: "allow" as const, deny: [], allow: [], tokens: [] };
  const limited = createScopedToken(base, "limited", ["127.0.0.1"], { rateLimitPerMin: 2 });
  savePolicy(limited.policy, policyFile);
  const budgeted = createScopedToken(limited.policy, "budgeted", ["127.0.0.1"], { maxRequests: 1 });
  savePolicy(budgeted.policy, policyFile);

  const server = await startServer({ port: 0, token: ADMIN, policyFile, gather: emptyGatherer });
  const base_ = `http://127.0.0.1:${server.port}`;
  const call = (tok: string): Promise<Response> =>
    fetch(`${base_}/v1/request`, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${upstream.port}/` }),
    });
  try {
    // Rate limit: 3rd request within the window -> 429.
    assert.equal((await call(limited.token)).status, 200);
    assert.equal((await call(limited.token)).status, 200);
    const limitedOut = await call(limited.token);
    assert.equal(limitedOut.status, 429);

    // Budget: 1st ok, 2nd -> 403 budget_exhausted.
    assert.equal((await call(budgeted.token)).status, 200);
    const budgetOut = await call(budgeted.token);
    assert.equal(budgetOut.status, 403);
    assert.ok(((await budgetOut.json()) as { error: string }).error.includes("budget"));

    // Admin stays unlimited; health exposes counters (no auth).
    assert.equal((await call(ADMIN)).status, 200);
    const health = (await (await fetch(`${base_}/health`)).json()) as { uptimeSec: number; requestsServed: number; inFlight: number };
    assert.ok(Number.isInteger(health.uptimeSec));
    assert.ok(health.requestsServed >= 3);
    assert.equal(health.inFlight, 0);
    assert.deepEqual(server.stats(), { uptimeSec: health.uptimeSec, requestsServed: health.requestsServed, inFlight: 0 });
  } finally {
    delete process.env.READ_COOKIES_USAGE_FILE;
    await server.close();
    await upstream.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server: concurrency ceiling returns 503 instead of piling up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "read-cookies-conc-"));
  let release: (() => void) | null = null;
  const gated = new Promise<void>((resolve) => { release = resolve; });
  const upstream = await startUpstream(async (req, res) => {
    await gated;
    res.writeHead(200);
    res.end("ok");
  });
  const server = await startServer({ port: 0, token: ADMIN, gather: emptyGatherer, maxConcurrent: 1 });
  const base = `http://127.0.0.1:${server.port}`;
  const call = (): Promise<Response> =>
    fetch(`${base}/v1/request`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${upstream.port}/` }),
    });
  try {
    const first = call();
    const second = call();
    assert.equal((await second).status, 503, "second concurrent request hits the ceiling");
    (release as unknown as () => void)();
    assert.equal((await first).status, 200);
  } finally {
    (release as unknown as () => void)();
    await server.close();
    await upstream.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadPolicy round-trips v2 token fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "policy-io-"));
  const file = join(dir, "policy.json");
  try {
    const base = { version: 1 as const, default: "deny" as const, deny: [], allow: [], tokens: [] };
    const { policy } = createScopedToken(base, "ops", ["api.example"], { expiresIn: "1h", maxRequests: 5, rateLimitPerMin: 10 });
    savePolicy(policy, file);
    const loaded = loadPolicy(file);
    const entry = loaded.tokens[0];
    assert.ok(entry !== undefined, "loaded entry must exist");
    assert.equal(loaded.default, "deny");
    assert.equal(entry.name, "ops");
    assert.ok((entry.expiresAt ?? "") !== "");
    assert.equal(entry.maxRequests, 5);
    assert.equal(entry.rateLimitPerMin, 10);
    // atomic write: no tmp residue
    assert.equal(existsSync(`${file}.tmp`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
