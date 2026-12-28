import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { executeProxiedRequest, type CookieGatherer, type ProxyRequestSpec } from "../src/httpproxy.ts";
import type { CookieEntry } from "../src/types.ts";

const SECRET = "s3cr3t-SavedBodyValue-2b1c0d";

function entry(value = SECRET): CookieEntry {
  return {
    browser: "chrome",
    profile: "Default",
    host: "127.0.0.1",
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

const gather =
  (entries: CookieEntry[]): CookieGatherer =>
  async () => ({ entries });

async function listen(handler: Parameters<typeof createServer>[1]): Promise<{ server: import("node:http").Server; url: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

function close(server: import("node:http").Server): void {
  server.closeAllConnections();
  server.close();
}

function tempFile(name: string): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "rc-b18-"));
  return { dir, file: join(dir, name) };
}

function spec(url: string, saveTo: string, patch: Partial<ProxyRequestSpec> = {}): ProxyRequestSpec {
  return {
    url,
    method: "GET",
    headers: {},
    params: [],
    browser: "chrome",
    followRedirects: true,
    timeoutMs: 10_000,
    saveTo,
    ...patch,
  };
}

// ---------- reproduce: the echo endpoint writes the cookie to disk ----------

test("reproduce: an echo endpoint reflects the cookie — the saveTo file must not keep the value", async () => {
  // The target echoes the Cookie header back — the classic echo/debug endpoint
  // and the exact path that used to write the value to disk verbatim.
  let received = "";
  const { server, url } = await listen((req, res) => {
    received = req.headers.cookie ?? "";
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`echoed cookie header: ${received}`);
  });
  const { dir, file } = tempFile("reproduce.txt");
  try {
    const response = await executeProxiedRequest(spec(`${url}/echo`, file), gather([entry()]));
    // The tool's own guarantee: the cookie header DID reach the target (that is
    // the whole point); the disclosure surface is what comes back.
    assert.equal(received, `sid=${SECRET}`, "the request carried the value (this is the injection working)");
    assert.deepEqual(response.cookiesInjected.map((s) => s.count), [1], "the cookie is injected into the request");
    const saved = readFileSync(file, "utf8");
    assert.ok(!saved.includes(SECRET), "the file on disk no longer holds the value");
    assert.ok(saved.includes("[REDACTED:cookie-value]"), "it holds the marker instead");
    assert.ok(response.redactedOccurrences >= 1, "the hit is counted like any other surface");
    assert.ok(response.saved?.includes("scrubbed"), "the response says what went to disk");
  } finally {
    close(server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveTo: a JSON body echoing the credential is scrubbed on disk, matching stdout behaviour", async () => {
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ received: req.headers.cookie, token: SECRET }));
  });
  const { dir, file } = tempFile("body.json");
  try {
    await executeProxiedRequest(spec(`${url}/api`, file), gather([entry()]));
    const saved = readFileSync(file, "utf8");
    assert.ok(!saved.includes(SECRET), "no value in the file");
    assert.ok(saved.includes("[REDACTED:cookie-value]"), "marker stands in for it");
    assert.ok(saved.includes("received"), "the rest of the body is intact");
    assert.ok(JSON.parse(saved) !== undefined, "the file stays valid JSON");
  } finally {
    close(server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveTo: a binary body embedding the cookie is scrubbed at base64 alignment", async () => {
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    // PNG-ish header then the cookie bytes — non-textual content type.
    res.end(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(req.headers.cookie ?? "")]));
  });
  const { dir, file } = tempFile("image.bin");
  try {
    const response = await executeProxiedRequest(spec(`${url}/blob`, file), gather([entry()]));
    const saved = Buffer.from(readFileSync(file));
    assert.ok(!saved.toString("utf8").includes(SECRET), "no value in the binary file");
    assert.equal(saved.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "the binary prefix survives");
    assert.ok(response.redactedOccurrences >= 1, "the base64 pass counted the hit");
  } finally {
    close(server);
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- the explicit opt-out ----------

test("saveTo: a response header echoing the credential is scrubbed in the returned headers", async () => {
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { "content-type": "text/plain", "x-debug-cookie": req.headers.cookie ?? "" });
    res.end("ok");
  });
  const { dir, file } = tempFile("header.txt");
  try {
    const response = await executeProxiedRequest(spec(`${url}/debug`, file), gather([entry()]));
    assert.ok(!JSON.stringify(response.headers).includes(SECRET), "the echoed header reaches the caller scrubbed");
    assert.ok(response.headers["x-debug-cookie"]?.includes("[REDACTED:cookie-value]"), "marker stands in");
  } finally {
    close(server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveTo --no-scrub: writes raw bytes and says so in the response", async () => {
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`raw echo: ${req.headers.cookie ?? ""}`);
  });
  const { dir, file } = tempFile("raw.txt");
  try {
    const response = await executeProxiedRequest(spec(`${url}/echo`, file, { scrubSecrets: false }), gather([entry()]));
    const saved = readFileSync(file, "utf8");
    assert.ok(saved.includes(SECRET), "byte-faithful by explicit request");
    assert.equal(response.redactedOccurrences, 0, "no scrubbing reported");
    assert.ok(response.saved?.includes("raw"), "the response tells the caller scrubbing was disabled");
  } finally {
    close(server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveTo: nothing is written when the target is unreachable", async () => {
  const { dir, file } = tempFile("never.txt");
  try {
    await assert.rejects(() => executeProxiedRequest(spec("http://127.0.0.1:1/none", file), gather([entry()])));
    assert.equal(existsSync(file), false, "no partial file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- CLI: the audit trail records the opt-out, and --no-scrub is byte-faithful ----------

function seedFirefoxCookie(fakeHome: string, value: string): void {
  const profileDir = join(fakeHome, "Library", "Application Support", "Firefox", "Profiles", "b18.default");
  mkdirSync(profileDir, { recursive: true });
  const db = new DatabaseSync(join(profileDir, "cookies.sqlite"));
  db.exec("CREATE TABLE moz_cookies (id INTEGER PRIMARY KEY, name TEXT, value TEXT, host TEXT, path TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER, creationTime INTEGER)");
  db.prepare("INSERT INTO moz_cookies (name, value, host, path, expiry, isSecure, isHttpOnly, sameSite, creationTime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("sid", value, "127.0.0.1", "/", 4102444800, 0, 1, 1, 1700000000000);
  db.close();
}

test("cli send --output: default file holds no cookie; --no-scrub is byte-faithful and audited scrub=off", async () => {
  const mk = mkdtempSync;
  const home = mk(join(tmpdir(), "rc-b18-home-"));
  const fakeHome = mk(join(tmpdir(), "rc-b18-browser-"));
  const plainFile = join(home, "plain.txt");
  const rawFile = join(home, "raw.txt");
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`echo: ${req.headers.cookie ?? ""}`);
  });
  seedFirefoxCookie(fakeHome, SECRET);
  try {
    const cli = join(import.meta.dirname, "..", "src", "cli.ts");
    const run = (out: string, extra: string[]): Promise<{ status: number; err: string }> =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [cli, "send", "--browser", "firefox", "--url", `${url}/echo`, "--output", out, ...extra], {
          env: { ...process.env, READ_COOKIES_HOME: home, HOME: fakeHome },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let err = "";
        child.stderr.on("data", (d) => { err += d; });
        child.on("close", (code) => resolve({ status: code ?? -1, err }));
        child.on("error", (e) => resolve({ status: -1, err: String(e) }));
      });
    const plain = await run(plainFile, []);
    assert.equal(plain.status, 0, plain.err);
    assert.ok(!readFileSync(plainFile, "utf8").includes(SECRET), "default saveTo file is scrubbed");
    const raw = await run(rawFile, ["--no-scrub"]);
    assert.equal(raw.status, 0, raw.err);
    const rawText = readFileSync(rawFile, "utf8");
    assert.ok(rawText.includes(`sid=${SECRET}`), `--no-scrub is byte-faithful (the cookie really was injected: ${rawText.trim().slice(0, 80)})`);
    assert.ok(readFileSync(plainFile, "utf8").includes("[REDACTED:cookie-value]"), "the scrubbed file carries the marker, proving the scrub fired");
    const events = readFileSync(join(home, "audit.log"), "utf8")
      .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as { event: string; detail?: string });
    assert.equal(events.filter((e) => e.event === "request" && e.detail === "scrub=off").length, 1, "the opt-out is audited");
    assert.equal(events.filter((e) => e.event === "request" && e.detail !== "scrub=off").length, 1, "the default request is audited without scrub=off");
  } finally {
    close(server);
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
