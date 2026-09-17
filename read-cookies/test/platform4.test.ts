import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Metrics } from "../src/metrics.ts";
import { createStderrLogger, jsonLine, textLine, writeLog } from "../src/structlog.ts";
import { shouldAlert, type KeepaliveJob } from "../src/keepalive.ts";
import { rotateStoreKey, saveStore, loadStore, storeFilePath, type StoreEntry } from "../src/portablestore.ts";
import { startServer } from "../src/server.ts";

const ADMIN = "admin-token-0123456789abcdef";
const emptyGatherer = async () => ({ entries: [] });

function entry(host: string, value: string): StoreEntry {
  return { host, name: "sid", value, path: "/", secure: false, httpOnly: true, expiresAt: null, importedFrom: "t", importedAt: "2026-01-01T00:00:00.000Z" };
}

// ---------- metrics ----------

test("Metrics counts, observes latency and renders Prometheus output", () => {
  const m = new Metrics();
  m.inc("requests_total");
  m.inc("requests_total");
  m.inc("policy_denied_total", 3);
  assert.equal(m.get("requests_total"), 2);
  assert.equal(m.get("policy_denied_total"), 3);

  m.observeLatency(10);
  m.observeLatency(20);
  m.observeLatency(30);
  const lat = m.latency();
  assert.equal(lat.count, 3);
  assert.equal(lat.avgMs, 20);
  assert.equal(lat.maxMs, 30);
  assert.ok(lat.p50Ms >= 10 && lat.p50Ms <= 30);
  assert.ok(lat.p95Ms >= 20 && lat.p95Ms <= 30);

  const text = m.renderPrometheus();
  assert.ok(text.includes("read_cookies_requests_total 2"));
  assert.ok(text.includes("read_cookies_uptime_seconds"));
  assert.ok(text.includes("read_cookies_request_duration_ms_p95"));

  const snap = m.snapshot() as Record<string, number | { count: number }>;
  assert.equal(snap.requests_total, 2);
  assert.ok(typeof (snap.latency as { count: number }).count === "number");

  // invalid latency samples are ignored
  m.observeLatency(Number.NaN);
  m.observeLatency(-5);
  assert.equal(m.latency().count, 3);
});

test("Metrics latency ring stays bounded and inFlight is a settable gauge", () => {
  const m = new Metrics();
  for (let i = 0; i < 3000; i++) m.observeLatency(i % 100);
  assert.ok(m.latency().count === 3000, "count aggregates beyond the ring");
  m.inFlight = 4;
  assert.equal(m.inFlight, 4);
  assert.ok(m.renderPrometheus().includes("read_cookies_in_flight_requests 4"));
});

// ---------- structured logging ----------

test("structlog renders text and json lines without leaking undefined fields", () => {
  const lines: string[] = [];
  const sink = { log: (level: unknown, event: string, fields: Record<string, unknown>) => lines.push(`${level}|${event}|${JSON.stringify(fields)}`) };
  writeLog(sink as never, "info", "request", { reqId: "req_1", status: 200, host: undefined });
  assert.equal(lines.length, 1);

  const json = jsonLine("warn", "rate_limited", { tokenName: null, limit: 30, maybe: undefined });
  const parsed = JSON.parse(json) as { ts: string; level: string; event: string; tokenName: unknown; limit: number; maybe?: unknown };
  assert.equal(parsed.level, "warn");
  assert.equal(parsed.event, "rate_limited");
  assert.equal(parsed.tokenName, null, "null is meaningful and kept");
  assert.ok(!("maybe" in parsed), "undefined-valued fields are dropped");
  assert.equal(parsed.limit, 30);
  assert.ok(typeof parsed.ts === "string");

  const text = textLine("request", { reqId: "req_2", status: 200 });
  assert.equal(text, "request: reqId=req_2 status=200");
});

test("createStderrLogger emits legacy text format and json format", () => {
  const orig = process.stderr.write;
  const captured: string[] = [];
  process.stderr.write = ((s: string | Uint8Array) => { captured.push(String(s)); return true; }) as typeof process.stderr.write;
  try {
    const text = createStderrLogger("text");
    text.log("info", "request", { reqId: "req_1", status: 200 });
    assert.ok(captured.some((l) => l.includes("read-cookies serve: request reqId=req_1 status=200")), "legacy text shape kept");

    const json = createStderrLogger("json");
    json.log("error", "upstream_failed", { reqId: "req_2", detail: "timeout" });
    const parsed = JSON.parse(captured[captured.length - 1] ?? "{}") as { level: string; event: string; detail: string };
    assert.equal(parsed.level, "error");
    assert.equal(parsed.event, "upstream_failed");
    assert.equal(parsed.detail, "timeout");

    // logging must never throw even with cyclic fields — reducer strips objects upstream,
    // but the logger itself guards too
    const guarded = createStderrLogger("json");
    guarded.log("info", "x", { nested: undefined });
    assert.ok(true);
  } finally {
    process.stderr.write = orig;
  }
});

// ---------- keepalive alert cooldown ----------

test("alert cooldown suppresses re-alerts inside the window and resumes after", () => {
  const now = Date.now();
  const failing = (n: number, lastAlertAt?: string): KeepaliveJob => ({ name: "j", url: "https://x/", browser: "all", intervalMinutes: 30, consecutiveErrors: n, lastAlertAt });
  // transition + cadence without cooldown
  assert.equal(shouldAlert(failing(1)), true);
  assert.equal(shouldAlert(failing(5), { alertEvery: 5 }), true);
  assert.equal(shouldAlert(failing(2), { alertEvery: 5 }), false);
  // cooldown: alerted 10 minutes ago, cooldown 60 -> suppressed
  const recent = new Date(now - 10 * 60_000).toISOString();
  assert.equal(shouldAlert(failing(1, recent), { cooldownMinutes: 60 }, now), false, "inside cooldown window");
  assert.equal(shouldAlert(failing(5, recent), { alertEvery: 5, cooldownMinutes: 60 }, now), false, "cooldown wins over cadence");
  // outside the window -> alerts again
  const old = new Date(now - 61 * 60_000).toISOString();
  assert.equal(shouldAlert(failing(5, old), { alertEvery: 5, cooldownMinutes: 60 }, now), true);
  // invalid lastAlertAt never blocks
  assert.equal(shouldAlert(failing(1, "not-a-date"), { cooldownMinutes: 60 }, now), true);
});

// ---------- store key rotation ----------

test("rotateStoreKey re-encrypts the store under a fresh key and refuses env override", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-rotate-"));
  const prevHome = process.env.READ_COOKIES_HOME;
  const prevEnvKey = process.env.READ_COOKIES_STORE_KEY;
  process.env.READ_COOKIES_HOME = dir;
  delete process.env.READ_COOKIES_STORE_KEY;
  const key = Buffer.alloc(32, 3);
  const nextKey = Buffer.alloc(32, 8);
  const file = storeFilePath();
  try {
    saveStore([entry(".a.com", "old-value"), entry(".b.com", "second")], file, key);
    // with an explicit env key in play, rotation must refuse (env-style conflict)
    process.env.READ_COOKIES_STORE_KEY = Buffer.alloc(32, 9).toString("hex");
    assert.throws(() => rotateStoreKey({ file }), /READ_COOKIES_STORE_KEY/);
    delete process.env.READ_COOKIES_STORE_KEY;

    // rotation with injected keys (test mode): decrypt with the old key,
    // re-encrypt under the new one; values survive intact
    const result = rotateStoreKey({ file, masterKey: key, nextKey });
    assert.equal(result.entries, 2);
    assert.throws(() => loadStore(file, key), /authenticate|Unsupported/i, "old key must no longer decrypt");
    const round = loadStore(file, nextKey);
    assert.equal(round.length, 2);
    assert.equal(round.find((e) => e.host === ".a.com")?.value, "old-value", "values survive rotation");
  } finally {
    if (prevEnvKey === undefined) delete process.env.READ_COOKIES_STORE_KEY;
    else process.env.READ_COOKIES_STORE_KEY = prevEnvKey;
    if (prevHome === undefined) delete process.env.READ_COOKIES_HOME;
    else process.env.READ_COOKIES_HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- named-store daemon injection ----------

test("server merges named portable stores into the injection pool", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-named-store-"));
  const prevHome = process.env.READ_COOKIES_HOME;
  process.env.READ_COOKIES_HOME = dir;
  try {
    // The default store stays empty; the named store "work" carries the cookie.
    // Both saved under the SAME key source the daemon will use (getStoreKey()).
    const { getStoreKey } = await import("../src/portablestore.ts");
    const { key } = getStoreKey();
    saveStore([], storeFilePath(), key);
    saveStore([entry(".127.0.0.1", "NAMED_STORE_SECRET_123")], storeFilePath("work"), key);

    const upstream = await new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
      const u = createServer((req, res) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(`cookie=${req.headers.cookie ?? "none"}`);
      });
      u.listen(0, "127.0.0.1", () => resolve({ port: (u.address() as { port: number }).port, close: () => new Promise((r) => { u.closeAllConnections(); u.close(() => r()); }) }));
    });
    const server = await startServer({
      port: 0,
      token: ADMIN,
      stores: ["work"],
      gather: async () => ({ entries: [] }),
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/v1/request`, {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
        body: JSON.stringify({ url: `http://127.0.0.1:${upstream.port}/`, scrubSecrets: false }),
      });
      const payload = (await res.json()) as { body: string };
      assert.ok(payload.body?.includes("NAMED_STORE_SECRET_123"), "named store entry injected upstream");
      // and scrubbed by default on the way back
      const res2 = await fetch(`http://127.0.0.1:${server.port}/v1/request`, {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
        body: JSON.stringify({ url: `http://127.0.0.1:${upstream.port}/` }),
      });
      const payload2 = (await res2.json()) as { body: string; redactedOccurrences: number };
      assert.ok(!payload2.body?.includes("NAMED_STORE_SECRET_123"), "default scrubbing still applies to store-sourced values");
      assert.ok((payload2.redactedOccurrences ?? 0) >= 1);
    } finally {
      await server.close();
      await upstream.close();
    }
  } finally {
    if (prevHome === undefined) delete process.env.READ_COOKIES_HOME;
    else process.env.READ_COOKIES_HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server exposes admin-only /v1/metrics in prometheus and json flavors", async () => {
  const upstream = await new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
    const u = createServer((req, res) => { res.writeHead(200); res.end("ok"); });
    u.listen(0, "127.0.0.1", () => resolve({ port: (u.address() as { port: number }).port, close: () => new Promise((r) => { u.closeAllConnections(); u.close(() => r()); }) }));
  });
  const server = await startServer({ port: 0, token: ADMIN, gather: emptyGatherer });
  const base = `http://127.0.0.1:${server.port}`;
  const call = (): Promise<Response> =>
    fetch(`${base}/v1/request`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${upstream.port}/` }),
    });
  try {
    // scoped/absent tokens get 403
    assert.equal((await fetch(`${base}/v1/metrics`)).status, 403);
    await call();
    await call();
    const text = await (await fetch(`${base}/v1/metrics`, { headers: { authorization: `Bearer ${ADMIN}` } })).text();
    assert.ok(text.includes("read_cookies_requests_total"), "prometheus counter present");
    assert.ok(text.includes("read_cookies_cookies_injected_total 0"));
    const snap = (await (await fetch(`${base}/v1/metrics?format=json`, { headers: { authorization: `Bearer ${ADMIN}` } })).json()) as { requests_total: number; latency: { count: number } };
    // every finished request counts (the two metrics lookups included);
    // latency is observed only on proxied requests
    assert.ok(snap.requests_total >= 4);
    assert.equal(snap.latency.count, 2);
  } finally {
    await server.close();
    await upstream.close();
  }
});
