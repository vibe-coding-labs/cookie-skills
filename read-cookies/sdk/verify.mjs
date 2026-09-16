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
import { rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";

const SDK_DIR = dirname(fileURLToPath(import.meta.url));
const RC_DIR = dirname(SDK_DIR);
const SECRET = "VERIFICATION_SECRET_do_not_leak";
const TOKEN = "verify-token-0123456789abcdef";

const has = (cmd) => { try { execSync(`${cmd} --version >/dev/null 2>&1`); return true; } catch { return false; } };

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
  { id: "perl", check: has("perl"), validate: validates.injected, run: (base, token, up) => [
      "perl", `-I${SDK_DIR}/perl`, "-MReadCookiesClient", "-e",
      `my $c = ReadCookiesClient->new(base_url => ${JSON.stringify(base)}, token => ${JSON.stringify(token)}); ` +
      `my $r = $c->request({ url => ${JSON.stringify(up + "/probe")} }); ` +
      `print "OK $r->{status} ", scalar(@{ $r->{cookiesInjected} }), "\n";`] },
  { id: "bash", validate: validates.countBody, check: has("bash"), run: (base, token, up) => [
      "bash", "-c",
      `curl -s -X POST ${base}/v1/cookies/count -H "content-type: application/json" ` +
      `-H "authorization: Bearer ${token}" --data-binary '{"browser":"chrome"}'`] },
  { id: "zsh", validate: validates.countBody, check: has("zsh"), run: (base, token, up) => [
      "zsh", "-c",
      `curl -s -X POST ${base}/v1/cookies/count -H "content-type: application/json" ` +
      `-H "authorization: Bearer ${token}" --data-binary '{"browser":"chrome"}'`] },
];

// Synthetic upstream: records the cookie header, returns a fixed JSON body.
let lastCookie;
const upstream = createServer((req, res) => {
  lastCookie = req.headers.cookie;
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
for (const c of CASES) {
  if (!c.check) { console.log(`skip: ${c.id} (toolchain not installed)`); continue; }
  lastCookie = undefined;
  const args = c.run(base, TOKEN, upstreamUrl);
  const result = await new Promise((resolve) => {
    const child = spawn(args[0], args.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
    child.on("close", (status) => { clearTimeout(timer); resolve({ status: status ?? 1, stdout, stderr }); });
  });
  const out = (result.stdout ?? "") + (result.stderr ?? "");
  const code = result.status ?? 1;
  const leaked = out.includes(SECRET) || (lastCookie ?? "").includes("reported");
  const injected = lastCookie !== undefined && lastCookie.includes("sid=" + SECRET);
  const ok = code === 0 && !leaked && (c.validate ? c.validate(out, injected) : injected && out.includes("OK"));
  if (ok) { pass++; console.log(`pass: ${c.id}`); }
  else { fail++; console.log(`FAIL: ${c.id} exit=${code} injected=${injected} leaked=${leaked}`); console.log(`ARGS: ${JSON.stringify(args)}`); console.log(out.slice(0, 500)); }
}

console.log(`\nverify: ${pass} passed, ${fail} failed`);
upstream.closeAllConnections(); upstream.close();
await server.close();
process.exit(fail > 0 ? 1 : 0);
