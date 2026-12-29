#!/usr/bin/env node
/**
 * Conformance harness: verifies that every language SDK driver satisfies the
 * shared scenario manifest (sdk/conformance/cases.json) against a live mock
 * daemon + fixture upstream.
 *
 * The fixture upstream serves:
 *   /echo        — 200, body echoes method + url + auth header (for scrub checks)
 *   /redirect/N  — N hops, then 200 at /final
 *   /propfind    — 207 (WebDAV verbs pass through)
 *
 * A "driver" is a per-language program (sdk/conformance/drivers/<id>.*)
 * that reads BASE, TOKEN, UPSTREAM and CASES_FILE from the environment,
 * walks the client-driven cases, and prints `PASS <id>` / `FAIL <id> ...`
 * lines. Protocol cases (raw daemon HTTP surface) are checked here, in the
 * harness, so every language is measured against the same rules.
 *
 * Run: node sdk/conformance.mjs [driver-ids...]
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { tmpdir } from "node:os";

const SDK_DIR = dirname(fileURLToPath(import.meta.url));
const CONF_DIR = join(SDK_DIR, "conformance");
const manifest = JSON.parse(readFileSync(join(CONF_DIR, "cases.json"), "utf8"));
const SECRET = manifest.secret;

const TOOLCHAIN_PROBES = {
  python: "python3 -c ''",
  node: "node --version",
  ruby: "ruby -v",
  php: "php -v",
  // the driver needs LWP::UserAgent, not just the interpreter — distros ship perl
  // without it (ubuntu runner image does), and that must count as "no toolchain".
  perl: "perl -MLWP::UserAgent -e 0",
  bash: "bash -c 'exit 0'",
  tcl: "sh -c \"echo 'exit 0' | tclsh\"",
  go: "go version",
};
const DRIVER_FILES = {
  python: ["drivers/python.py", ["python3"]],
  node: ["drivers/node.mjs", ["node"]],
  ruby: ["drivers/ruby.rb", ["ruby"]],
  php: ["drivers/php.php", ["php"]],
  perl: ["drivers/perl.pl", ["perl"]],
  bash: ["drivers/bash.sh", ["bash"]],
  tcl: ["drivers/tcl.tcl", ["tclsh"]],
  go: ["drivers/go.go", ["go", "run"]],
};

// All child processes are spawned asynchronously on purpose: a synchronous
// spawn (execSync/spawnSync) runs a nested libuv poll that does NOT service
// the in-process mock daemon, so a driver's HTTP request to it would hang
// until the spawn timeout — a guaranteed parent/child deadlock.
const runCapture = (args, env = {}, timeoutMs = 120_000) => new Promise((resolve) => {
  let settled = false;
  const done = (code, out) => { if (!settled) { settled = true; resolve({ code, out }); } };
  let out = "";
  const child = spawn(args[0], args.slice(1), {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("close", (code) => done(code ?? -1, out));
  child.on("error", () => done(-1, out));
  setTimeout(() => { child.kill("SIGKILL"); done(-1, `${out}\n[harness] driver timed out after ${timeoutMs}ms`); }, timeoutMs);
});

const has = async (probe) => (await runCapture(["/bin/bash", "-c", probe], {}, 10_000)).code === 0;

// ---------- fixture upstream ----------
const hopCounts = new Map();
const upstream = createServer((req, res) => {
  const url = req.url ?? "/";
  const redirect = /^\/redirect\/(\d+)$/.exec(url);
  if (redirect !== null) {
    // /redirect/N: serve N redirects (per-URL counter), then the 200 final
    const hops = Number(redirect[1]);
    const seen = hopCounts.get(url) ?? 0;
    hopCounts.set(url, seen + 1);
    if (seen >= hops) {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`final after ${hops} hops method=${req.method}`);
    } else {
      res.writeHead(302, { location: url });
      res.end();
    }
    return;
  }
  if (url.startsWith("/hang")) {
    const ms = Math.min(Number(new URL(url, "http://x").searchParams.get("ms") ?? "2000"), 10_000);
    setTimeout(() => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`finally after ${ms}ms`);
    }, ms);
    return;
  }
  if (url === "/propfind") {
    res.writeHead(207, { "content-type": "text/plain" });
    res.end(`method=${req.method}`);
    return;
  }
  // /echo: reflect method, url and the Cookie header — the daemon injects the
  // credential as a Cookie, so the scrub layer's redaction of it on the way
  // back to the caller is observable here.
  res.writeHead(200, { "content-type": "text/plain" });
  res.end(`method=${req.method} url=${url} cookie=${req.headers.cookie ?? "none"}`);
});
await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

// ---------- mock daemon (fake gatherer: one cookie for ANY host) ----------
const { startServer } = await import(join(dirname(SDK_DIR), "src", "server.ts"));
const TOKEN = "conformance-token-0123456789abcdef";
const server = await startServer({
  port: 0,
  token: TOKEN,
  gather: async (targetUrl) => ({
    entries: [{
      browser: "chrome", profile: "Default", host: targetUrl.hostname,
      name: "sid", value: SECRET, path: "/", secure: false, httpOnly: true,
      sameSite: "lax", createdAt: null, expiresAt: null, session: true,
    }],
  }),
});
const base = `http://127.0.0.1:${server.port}`;

// ---------- protocol cases (raw daemon HTTP surface, language-agnostic) ----------
const substitute = (v) => typeof v === "string" ? v.replaceAll("@up", upstreamUrl) : v;
const deepSubstitute = (obj) => JSON.parse(JSON.stringify(obj).replaceAll("@up", upstreamUrl));

let pass = 0, fail = 0;
const failures = [];

for (const c of manifest.cases.filter((x) => x.client === false)) {
  const proto = deepSubstitute(c.protocol ?? {});
  const headers = { "content-type": "application/json" };
  if (proto.auth === "admin") headers.authorization = `Bearer ${TOKEN}`;
  else if (proto.auth === "wrong") headers.authorization = "Bearer wrong-token";
  let status = 0;
  let payload = null;
  try {
    const res = await fetch(base + proto.path, { method: proto.method, headers, body: proto.body });
    status = res.status;
    const text = await res.text();
    try { payload = JSON.parse(text); } catch { payload = text; }
  } catch { /* network errors surface as status 0 -> FAIL */ }
  const problems = [];
  if (c.expect?.status !== undefined && status !== c.expect.status) problems.push(`expected ${c.expect.status}, got ${status}`);
  if (c.expect?.bodyContains !== undefined) {
    const body = typeof payload === "object" && payload !== null && "body" in payload ? String(payload.body ?? "") : String(payload ?? "");
    if (!body.includes(c.expect.bodyContains)) problems.push(`body does not contain ${JSON.stringify(c.expect.bodyContains)}`);
  }
  if (c.expect?.redirects !== undefined) {
    const chain = typeof payload === "object" && payload !== null ? payload.redirectChain : undefined;
    if (!Array.isArray(chain) || chain.length !== c.expect.redirects) problems.push(`expected redirectChain length ${c.expect.redirects}`);
  }
  if (c.expect?.redirectsGte !== undefined) {
    const chain = typeof payload === "object" && payload !== null ? payload.redirectChain : undefined;
    if (!Array.isArray(chain) || chain.length < c.expect.redirectsGte) problems.push(`expected redirectChain >= ${c.expect.redirectsGte}`);
  }
  const ok = problems.length === 0;
  if (ok) { pass += 1; console.log(`pass: ${c.id} (protocol)`); }
  else { fail += 1; failures.push(`${c.id}: ${problems.join("; ")}`); }
}

// ---------- client-driven cases via per-language drivers ----------
const driverIds = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const selected = driverIds.length > 0 ? driverIds : Object.keys(DRIVER_FILES);

for (const id of selected) {
  const spec = DRIVER_FILES[id];
  if (spec === undefined) { console.log(`skip: ${id} (no driver)`); continue; }
  const [relFile, prefix] = spec;
  const driverFile = join(CONF_DIR, relFile);
  if (!existsSync(driverFile)) { console.log(`skip: ${id} (driver file missing)`); continue; }
  if (!(await has(TOOLCHAIN_PROBES[id] ?? "false"))) { console.log(`skip: ${id} (toolchain not installed)`); continue; }

  const clientCases = manifest.cases.filter((x) => x.client === true);
  hopCounts.clear(); // per-driver run: each driver must see its own fresh redirect chains
  const casesFile = join(mkdtempSync(join(tmpdir(), "conf-")), "cases.json");
  writeFileSync(casesFile, JSON.stringify({ secret: SECRET, cases: clientCases }, null, 2));

  const args = [...prefix, driverFile];
  let out = "", code = 1;
  const r = await runCapture(args, {
    BASE: base, TOKEN, UPSTREAM: upstreamUrl, CASES_FILE: casesFile, SECRET,
    SDK_GO_FILE: join(SDK_DIR, "go", "readcookies.go"),
  });
  out = r.out;
  code = r.code;
  const expectedIds = clientCases.map((c) => c.id);
  const passLines = new Set([...out.matchAll(/^PASS (\S+)$/gm)].map((m) => m[1]));
  const skipLines = new Set([...out.matchAll(/^SKIP (\S+)(.*)$/gm)].map((m) => m[1]));
  const failLines = [...out.matchAll(/^FAIL (\S+)(.*)$/gm)].map((m) => `${m[1]}${m[2]}`);
  const missing = expectedIds.filter((x) => !passLines.has(x) && !skipLines.has(x));
  const leaked = out.includes(SECRET);
  if (code === 0 && missing.length === 0 && failLines.length === 0 && !leaked) {
    pass += 1; console.log(`pass: ${id} (driver, ${expectedIds.length} cases)`);
  } else {
    fail += 1;
    failures.push(`${id}: missing=[${missing.join(",")}] fails=[${failLines.join("; ")}] leaked=${leaked}\n${out.slice(0, 400)}`);
  }
}

console.log(`\nconformance: ${pass} passed, ${fail} failed`);
for (const f of failures) console.log(`  ! ${f}`);
upstream.closeAllConnections(); upstream.close();
await server.close();
process.exit(fail > 0 ? 1 : 0);
