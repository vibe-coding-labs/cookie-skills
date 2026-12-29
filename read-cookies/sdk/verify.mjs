#!/usr/bin/env node
/**
 * Live verification harness: starts the read-cookies daemon with a synthetic
 * cookie gatherer, then executes the SDK clients whose language toolchains are
 * installed, asserting that the request succeeds and the cookie value never
 * appears in client-visible output.
 *
 * Run: node sdk/verify.mjs
 * Requires Node >= 22.18 (native TS import of src/server.ts).
 */
import { spawn, execSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";

const SDK_DIR = dirname(fileURLToPath(import.meta.url));
const RC_DIR = dirname(SDK_DIR);
const SECRET = "VERIFICATION_SECRET_do_not_leak";
// C-family clients read the default token file; align the daemon token with it
// when it exists so every transport style can be exercised against one daemon.
const DEFAULT_TOKEN_FILE = `${process.env.HOME}/.read-cookies/token`;
const TOKEN = existsSync(DEFAULT_TOKEN_FILE) ? readFileSync(DEFAULT_TOKEN_FILE, "utf8").trim()
                                             : "verify-token-0123456789abcdef";

const has = (cmd) => { try { execSync(`${cmd} --version >/dev/null 2>&1`); return true; } catch { return false; } };
// tclsh has no --version flag (it would open a REPL); probe with a one-liner.
const hasTclsh = () => { try { execSync(`echo 'exit 0' | tclsh 2>/dev/null`); return true; } catch { return false; } };
// go's flag is `go version`, not `go --version`.
const hasGo = () => { try { execSync(`go version >/dev/null 2>&1`); return true; } catch { return false; } };
// Shells are the one family whose `--version` flag is unreliable (macOS /bin/ksh
// ignores it, some zsh builds treat it as a script), so probe by command name.
const haveCommand = (cmd) => {
  try { execSync(`command -v ${cmd} >/dev/null 2>&1`); return true; } catch { return false; }
};
const hasKsh = haveCommand("ksh");
const hasZsh = haveCommand("zsh");
const hasBash = haveCommand("bash");
// the perl client needs LWP::UserAgent; a distro perl without it is not a
// usable toolchain, same rule the conformance harness applies.
const hasPerl = () => { try { execSync("perl -MLWP::UserAgent -e 0"); return true; } catch { return false; } };

const validates = {
  injected: (out, injected) => injected && out.includes("OK"),
  countBody: (out) => out.includes('"total"'),
};
const CASES = [
  { id: "python", validate: validates.injected, check: has("python3"), run: (base, token, up) => [
      "python3", "-c",
      `import json,sys; sys.path.insert(0, ${JSON.stringify(join(SDK_DIR, "python"))}); ` +
      `from read_cookies_client import ReadCookiesClient; ` +
      `c = ReadCookiesClient(base_url=${JSON.stringify(base)}, token=${JSON.stringify(token)}); ` +
      `r = c.request({"url": ${JSON.stringify(up + "/probe")}}); ` +
      `print("OK", r["status"], len(r["cookiesInjected"])); print("COUNT", c.count()["total"])`] },
  { id: "javascript-node", check: has("node"), validate: validates.injected, run: (base, token, up) => [
      "node", "--input-type=module", "-e",
      `import { ReadCookiesClient } from ${JSON.stringify(join(SDK_DIR, "node", "read-cookies-client.mjs"))};
       const c = new ReadCookiesClient({ baseUrl: ${JSON.stringify(base)}, token: ${JSON.stringify(token)} });
       const r = await c.request({ url: ${JSON.stringify(up + "/probe")} });
       console.log("OK", r.status, r.cookiesInjected.length);
       console.log("COUNT", (await c.count({ browser: "chrome" })).total);`] },
  { id: "php", check: has("php"), validate: validates.injected, run: (base, token, up) => [
      "php", "-r",
      `require ${JSON.stringify(join(SDK_DIR, "php", "read_cookies_client.php"))}; ` +
      `$c = new ReadCookiesClient(${JSON.stringify(base)}, ${JSON.stringify(token)}); ` +
      `$r = $c->request(array("url" => ${JSON.stringify(up + "/probe")})); ` +
      `echo "OK ", $r["status"], " ", count($r["cookiesInjected"]), PHP_EOL; ` +
      `echo "COUNT ", $c->count()["total"], PHP_EOL;`] },
  { id: "ruby", check: has("ruby"), validate: validates.injected, run: (base, token, up) => [
      "ruby", "-e",
      `require ${JSON.stringify(join(SDK_DIR, "ruby", "read_cookies_client.rb"))}; ` +
      `c = ReadCookiesClient.new(base_url: ${JSON.stringify(base)}, token: ${JSON.stringify(token)}); ` +
      `r = c.request({ url: ${JSON.stringify(up + "/probe")} }); ` +
      `puts "OK #{r['status']} #{r['cookiesInjected'].length}"; puts "COUNT #{c.count['total']}"`] },
  { id: "perl", check: hasPerl, validate: validates.injected, run: (base, token, up) => [
      "perl", `-I${SDK_DIR}/perl`, "-MReadCookiesClient", "-e",
      `my $c = ReadCookiesClient->new(base_url => ${JSON.stringify(base)}, token => ${JSON.stringify(token)}); ` +
      `my $r = $c->request({ url => ${JSON.stringify(up + "/probe")} }); ` +
      `print "OK $r->{status} ", scalar(@{ $r->{cookiesInjected} }), "\n";`] },

  { id: "bash", validate: validates.countBody, check: hasBash, run: (base, token, up) => [
      "bash", "-c",
      `curl -s -X POST ${base}/v1/cookies/count -H "content-type: application/json" ` +
      `-H "authorization: Bearer ${token}" --data-binary '{"browser":"chrome"}'`] },
  { id: "zsh", validate: validates.countBody, check: hasZsh, run: (base, token, up) => [
      "zsh", "-c",
      `curl -s -X POST ${base}/v1/cookies/count -H "content-type: application/json" ` +
      `-H "authorization: Bearer ${token}" --data-binary '{"browser":"chrome"}'`] },
  { id: "ksh", validate: validates.countBody, check: hasKsh, run: (base, token, up) => [
      "ksh", "-c",
      `curl -s -X POST ${base}/v1/cookies/count -H "content-type: application/json" ` +
      `-H "authorization: Bearer ${token}" --data-binary '{"browser":"chrome"}'`] },
];

const BUILD_CASES = [
  { id: "java", check: has("javac"), run: (base, token, tmp) => [
      "bash", "-c",
      `set -e; T=${tmp}/java; mkdir -p $T; ` +
      `javac -d $T ${join(SDK_DIR, "java", "ReadCookiesClient.java")} && ` +
      `cd $T && READ_COOKIES_TOKEN=${token} READ_COOKIES_BASE_URL=${base} java -cp $T ReadCookiesClient`] },
  { id: "swift", check: has("swiftc"), run: (base, token, tmp) => [
      "bash", "-c",
      `set -e; T=${tmp}/swift; mkdir -p $T; ` +
      `cat > $T/main.swift <<'EOT'
import Dispatch
import Foundation
let client = ReadCookiesClient()
let sem = DispatchSemaphore(value: 0)
Task {
    defer { sem.signal() }
    do { let r = try await client.count(["browser": "chrome"]); print("BODY", r) }
    catch { print("ERR \(error)") }
}
sem.wait()
EOT
      swiftc -o $T/rcc ${join(SDK_DIR, "swift", "ReadCookiesClient.swift")} $T/main.swift && ` +
      `READ_COOKIES_TOKEN=${token} READ_COOKIES_BASE_URL=${base} $T/rcc`] },
  { id: "c", check: has("cc"), run: (base, token, tmp) => [
      "bash", "-c",
      `set -e; T=${tmp}/c; mkdir -p $T; ` +
      `cc ${join(SDK_DIR, "c", "read_cookies_client.c")} -o $T/rcc && ` +
      // the C client shells out to curl and reads the token itself: without
      // READ_COOKIES_TOKEN it would only find one in ~/.read-cookies/token,
      // which the hermetic CI home deliberately does not have.
      `READ_COOKIES_TOKEN=${token} READ_COOKIES_BASE_URL=${base} $T/rcc`] },
  { id: "cpp", check: has("c++"), run: (base, token, tmp) => [
      "bash", "-c",
      `set -e; T=${tmp}/cpp; mkdir -p $T; ` +
      `c++ -std=c++17 ${join(SDK_DIR, "cpp", "read_cookies_client.cpp")} -o $T/rcc && ` +
      `READ_COOKIES_TOKEN=${token} READ_COOKIES_BASE_URL=${base} $T/rcc`] },
  { id: "go", check: hasGo, run: (base, token, tmp) => [
      "bash", "-c",
      `set -e; cd ${tmp}; ` +
      `READ_COOKIES_TOKEN=${token} READ_COOKIES_BASE_URL=${base} go run ${join(SDK_DIR, "go", "readcookies.go")} --domain 127.0.0.1`] },
  { id: "bun", check: has("bun"), run: (base, token, tmp) => {
      const script = join(tmp, "main.mjs");
      writeFileSync(script,
        `import { ReadCookiesClient } from ${JSON.stringify(join(SDK_DIR, "node", "read-cookies-client.mjs"))};\n` +
        `const c = new ReadCookiesClient({ baseUrl: ${JSON.stringify(base)}, token: ${JSON.stringify(token)} });\n` +
        `const r = await c.count({ browser: "chrome" });\n` +
        `console.log("BODY", JSON.stringify(r));\n`);
      return ["bash", "-c", `cd ${tmp} && bun run main.mjs`];
    } },
  { id: "tcl", check: hasTclsh, run: (base, token, tmp) => {
      const script = join(tmp, "main.tcl");
      writeFileSync(script,
        `source ${JSON.stringify(join(SDK_DIR, "tcl", "read_cookies_client.tcl"))}\n` +
        `set c [ReadCookiesClient::new]\n` +
        `puts [ReadCookiesClient::count $c {browser chrome}]\n`);
      return ["bash", "-c",
        `READ_COOKIES_TOKEN=${token} READ_COOKIES_BASE_URL=${base} tclsh ${JSON.stringify(script)}`];
    } },
];

// Synthetic upstream: records the cookie header PER PATH (so fully parallel
// cases never observe each other's injections), returns a fixed JSON body.
const cookieByPath = new Map();
const upstream = createServer((req, res) => {
  cookieByPath.set(req.url, req.headers.cookie);
  res.writeHead(200, { "content-type": "application/json" });
  res.end('{"ok":true}');
});
await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

// Daemon with a fake gatherer: candidate cookie for ANY host, scoped at execute time.
const { startServer } = await import(join(RC_DIR, "src", "server.ts"));
const server = await startServer({
  port: 0,
  token: TOKEN,
  gather: async (targetUrl) => ({ entries: [{
    browser: "chrome", profile: "Default", host: targetUrl.hostname,
    name: "sid", value: SECRET, path: "/", secure: false, httpOnly: true,
    sameSite: "lax", createdAt: null, expiresAt: null, session: true,
  }] }) });
const base = `http://127.0.0.1:${server.port}`;

let pass = 0, fail = 0;

/** Run async jobs with a concurrency ceiling; results keep input order. */
async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

// Fully parallel: every case hits its OWN upstream path, so the per-path
// cookie recording makes injection assertions independent of scheduling.
// The shared daemon's concurrency ceiling (8) is far above the pool size.
await mapPool(CASES, 4, async (c, i) => {
  if (!c.check) { console.log(`skip: ${c.id} (toolchain not installed)`); return; }
  const casePath = `/case/${c.id}`;
  const caseUpstream = upstreamUrl + casePath;
  const args = c.run(base, TOKEN, caseUpstream);
  const result = await new Promise((resolve) => {
    const child = spawn(args[0], args.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
    // Without an 'error' listener a spawn failure (ENOENT) is an uncaught
    // 'error' event and takes down the whole harness; a missing binary
    // belongs here as one failing case, never as a dead run.
    child.on("error", (err) => { clearTimeout(timer); resolve({ status: 127, stdout, stderr: stderr + String(err) }); });
    child.on("close", (status) => { clearTimeout(timer); resolve({ status: status ?? 1, stdout, stderr }); });
  });
  const out = (result.stdout ?? "") + (result.stderr ?? "");
  const code = result.status ?? 1;
  const injected = [...cookieByPath.entries()].some(
    ([p, c]) => p.startsWith(casePath) && (c ?? "").includes("sid=" + SECRET),
  );
  const leaked = out.includes(SECRET);
  const ok = code === 0 && !leaked && (c.validate ? c.validate(out, injected) : injected && out.includes("OK"));
  if (ok) { pass++; console.log(`pass: ${c.id}`); }
  else { fail++; console.log(`FAIL: ${c.id} exit=${code} injected=${injected} leaked=${leaked}`); console.log(`ARGS: ${JSON.stringify(args)}`); console.log(out.slice(0, 500)); }
});

// Build+run cases also run with bounded parallelism (2 — compilers are heavy).
await mapPool(BUILD_CASES, 2, async (c) => {
  if (!c.check) { console.log(`skip: ${c.id} (toolchain not installed)`); return; }
  const tmp = mkdtempSync(join(tmpdir(), "sdk-build-"));
  try {
    const args = c.run(base, TOKEN, tmp);
    let out = "", code = 0;
    await new Promise((resolve) => {
      const child = spawn(args[0], args.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
      child.on("error", (err) => { clearTimeout(timer); code = 127; out += String(err); resolve(); });
      child.on("close", (status) => { clearTimeout(timer); code = status ?? 1; resolve(); });
    });
    const ok = code === 0 && out.includes("total") && !out.includes("VERIFICATION_SECRET");
    if (ok) { pass++; console.log(`pass: ${c.id} (build+run)`); }
    else { fail++; console.log(`FAIL: ${c.id} (build+run)\n${out.slice(0, 600)}`); }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\nverify: ${pass} passed, ${fail} failed`);
upstream.closeAllConnections(); upstream.close();
await server.close();
process.exit(fail > 0 ? 1 : 0);
