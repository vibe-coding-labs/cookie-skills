import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { maskKeyValues } from "../src/keysview.ts";
import type { AuditEvent } from "../src/audit.ts";

const CLI = join(import.meta.dirname, "..", "src", "cli.ts");
const SECRET = "LS_SECRET_VALUE_0123456789";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

// ---------- LevelDB log fixtures (same framing the scanner parses) ----------

function varintBuf(n: number): Buffer {
  const out: number[] = [];
  let v = n;
  while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
  out.push(v);
  return Buffer.from(out);
}

function logRecord(userKey: Buffer, value: Buffer, seq: number): Buffer {
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(seq, 0);
  trailer.writeUInt32LE(1, 4);
  const internal = Buffer.concat([userKey, trailer]);
  const batchHeader = Buffer.alloc(12);
  batchHeader.writeUInt32LE(seq, 0);
  batchHeader.writeUInt32LE(1, 8);
  const entry = Buffer.concat([
    Buffer.from([0x01]), varintBuf(internal.length), internal, varintBuf(value.length), value,
  ]);
  const payload = Buffer.concat([batchHeader, entry]);
  const header = Buffer.alloc(7);
  const c = crc32(payload) >>> 0;
  header.writeUInt32LE((((c >> 15) | (c << 17)) + 0xa282ead8) >>> 0, 0);
  header.writeUInt16LE(payload.length, 4);
  header.writeUInt8(1, 6);
  return Buffer.concat([header, payload]);
}

const utf16Value = (s: string): Buffer => Buffer.concat([Buffer.from([0x01]), Buffer.from(s, "utf16le")]);

/**
 * Seed a Chromium data dir for one key. Returns the fake HOME so the CLI
 * resolves the browser's userDataDir there (browsers.ts derives paths from
 * homedir(), which honours $HOME).
 */
function seedChrome(fakeHome: string, key: string, value: string): void {
  const leveldb = join(fakeHome, "Library", "Application Support", "Google", "Chrome", "Default", "Local Storage", "leveldb");
  mkdirSync(leveldb, { recursive: true });
  const userKey = Buffer.concat([Buffer.from("_https://example.com"), Buffer.from([0]), Buffer.from([1]), Buffer.from(key, "utf8")]);
  writeFileSync(join(leveldb, "000003.log"), logRecord(userKey, utf16Value(value), 10));
}

function runCli(args: string[], home: string, fakeHome: string): { status: number; out: string; err: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, READ_COOKIES_HOME: home, HOME: fakeHome },
    timeout: 60_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function readAudit(home: string): AuditEvent[] {
  const f = join(home, "audit.log");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as AuditEvent);
}

// ---------- the masking helper ----------

test("maskKeyValues: plaintext never survives, only key names and length fingerprints", () => {
  const masked = maskKeyValues([
    { origin: "https://example.com", key: "auth_token", value: SECRET, source: "000003.log" },
    { origin: "https://example.com", key: "empty-slot", value: "", source: "000003.lo" + "g" },
  ]);
  assert.equal(masked.length, 2);
  assert.equal(masked[0]?.key, "auth_token");
  assert.equal(masked[0]?.value, `redacted(len=${Buffer.byteLength(SECRET, "utf8")})`);
  assert.equal(masked[1]?.value, "", "an empty value stays visibly empty");
  assert.ok(!JSON.stringify(masked).includes(SECRET), "no fragment of the value survives");
  assert.equal(masked[0]?.source, "000003.log", "source stays visible for provenance");
});

// ---------- CLI: default output is masked ----------

test("cli keys: defaults to key names only — no localStorage plaintext in stdout", () => {
  const home = tempDir("rc-b13-home-");
  const fakeHome = tempDir("rc-b13-browser-");
  try {
    seedChrome(fakeHome, "auth_token", SECRET);
    const r = runCli(["keys", "--browser", "chrome", "--auth-origin", "https://example.com"], home, fakeHome);
    assert.equal(r.status, 0, r.err);
    assert.ok(r.out.includes("auth_token"), "key name is listed");
    assert.ok(!r.out.includes(SECRET), "value plaintext is absent");
    assert.ok(r.out.includes("redacted(len="), "a length fingerprint replaces the value");
    const reads = readAudit(home).filter((e) => e.event === "keys_read");
    assert.equal(reads.length, 1);
    assert.ok(reads[0]?.detail?.includes("revealed=false"));
    assert.ok(!JSON.stringify(reads).includes(SECRET), "audit carries no value material");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

// ---------- CLI: reveal requires confirmation ----------

test("cli keys --reveal: refused in a non-interactive session without --yes", () => {
  const home = tempDir("rc-b13-home-");
  const fakeHome = tempDir("rc-b13-browser-");
  try {
    seedChrome(fakeHome, "auth_token", SECRET);
    const r = runCli(["keys", "--browser", "chrome", "--auth-origin", "https://example.com", "--reveal"], home, fakeHome);
    assert.equal(r.status, 2, "usage error exit");
    assert.ok(r.err.includes("non-interactive"), "error explains why");
    assert.ok(!r.out.includes(SECRET), "nothing revealed");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("cli keys --reveal --yes: reveals after explicit confirmation, warns, and audits", () => {
  const home = tempDir("rc-b13-home-");
  const fakeHome = tempDir("rc-b13-browser-");
  try {
    seedChrome(fakeHome, "auth_token", SECRET);
    const r = runCli(["keys", "--browser", "chrome", "--auth-origin", "https://example.com", "--reveal", "--yes"], home, fakeHome);
    assert.equal(r.status, 0, r.err);
    assert.ok(r.out.includes(SECRET), "--yes is the explicit user confirmation");
    assert.ok(r.err.includes("PLAINTEXT"), "loud stderr warning accompanies the reveal");
    const reads = readAudit(home).filter((e) => e.event === "keys_read");
    assert.equal(reads.length, 1);
    assert.ok(reads[0]?.detail?.includes("revealed=true") || reads[0]?.detail?.includes("values revealed"));
    assert.ok(!JSON.stringify(reads).includes(SECRET), "the audit entry never stores the value");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

// ---------- real PTY: keys --reveal prompts and honours the answer ----------

function ptyUsable(): boolean {
  const r = spawnSync("script", ["-qec", "true", "/dev/null"], { timeout: 10_000, encoding: "utf8" });
  return r.status === 0;
}

function runInPty(command: string, home: string, fakeHome: string, answer: string): Promise<{ status: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn("script", ["-qec", command, "/dev/null"], {
      env: { ...process.env, READ_COOKIES_HOME: home, HOME: fakeHome },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("close", (code) => { clearTimeout(timer); resolve({ status: code ?? -1, out }); });
    child.on("error", () => { clearTimeout(timer); resolve({ status: -1, out }); });
    child.stdin.write(`${answer}\n`);
  });
}

test("cli keys --reveal in a real TTY: prompts, 'no' aborts cleanly, 'yes' reveals", { skip: !ptyUsable() && "`script` PTY helper unavailable" }, async () => {
  const homeNo = tempDir("rc-b15-home-");
  const homeYes = tempDir("rc-b15-home-");
  const fakeHome = tempDir("rc-b15-browser-");
  try {
    seedChrome(fakeHome, "auth_token", SECRET);
    const args = ["keys", "--browser", "chrome", "--auth-origin", "https://example.com", "--reveal"];
    const no = await runInPty(`${process.execPath} ${CLI} ${args.join(" ")}`, homeNo, fakeHome, "no");
    assert.equal(no.status, 0, "declining is not an error");
    assert.ok(no.out.includes("Type 'yes' to confirm"), "the prompt is shown");
    assert.ok(no.out.includes("aborted — no values were revealed"));
    assert.ok(!no.out.includes(SECRET), "declining reveals nothing");

    const yes = await runInPty(`${process.execPath} ${CLI} ${args.join(" ")}`, homeYes, fakeHome, "yes");
    assert.equal(yes.status, 0);
    assert.ok(yes.out.includes(SECRET), "typing yes reveals");
    assert.ok(yes.out.includes("PLAINTEXT"), "stderr warning still accompanies the reveal");
  } finally {
    rmSync(homeNo, { recursive: true, force: true });
    rmSync(homeYes, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
