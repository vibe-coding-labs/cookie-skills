import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { confirmPlaintext, ConfirmationRequired } from "../src/confirm.ts";
import type { AuditEvent } from "../src/audit.ts";

const CLI = join(import.meta.dirname, "..", "src", "cli.ts");
const SECRET = "FF_SECRET_COOKIE_0123456789";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Seed a Firefox profile under the fake HOME whose paths browsers.ts resolves. */
function seedFirefox(fakeHome: string): void {
  const profileDir = join(fakeHome, "Library", "Application Support", "Firefox", "Profiles", "t3.default");
  mkdirSync(profileDir, { recursive: true });
  const db = new DatabaseSync(join(profileDir, "cookies.sqlite"));
  db.exec(`CREATE TABLE moz_cookies (
    id INTEGER PRIMARY KEY, name TEXT, value TEXT, host TEXT, path TEXT,
    expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER, creationTime INTEGER)`);
  db.prepare(`INSERT INTO moz_cookies (name, value, host, path, expiry, isSecure, isHttpOnly, sameSite, creationTime)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run("sid", SECRET, ".example.com", "/", 4102444800, 1, 1, 1, 1700000000000);
  db.close();
}

function runCli(args: string[], home: string, fakeHome: string): Promise<{ status: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, READ_COOKIES_HOME: home, HOME: fakeHome },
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

function readAudit(home: string): AuditEvent[] {
  const f = join(home, "audit.log");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as AuditEvent);
}

/**
 * Ask the gate for consent through a synthetic terminal: the confirmation
 * takes `input`/`output` streams so the test never touches process.stdin (a
 * global mutation leaks between tests in the same file).
 */
async function askInTerminal(answer: string | null): Promise<{ ok?: boolean; error?: Error; shown: string }> {
  const input = new PassThrough();
  Object.defineProperty(input, "isTTY", { value: true });
  const output = new PassThrough();
  let shown = "";
  output.on("data", (d) => { shown += d.toString(); });
  if (answer !== null) input.write(answer);
  const promise = confirmPlaintext("cookies --reveal", { confirmed: false, question: "confirm? ", input, output });
  input.end();
  try {
    return { ok: await promise, shown };
  } catch (error) {
    return { error: error as Error, shown };
  }
}

// ---------- confirm.ts: the gate itself ----------

test("confirmPlaintext: a TTY prompts and only 'yes'/'y' consents", async () => {
  const yes = await askInTerminal("Yes\n");
  assert.equal(yes.ok, true);
  assert.ok(yes.shown.includes("confirm? "), "the question is shown in the terminal");

  const no = await askInTerminal("sure thing\n");
  assert.equal(no.ok, false, "any other answer aborts");

  const closed = await askInTerminal(null);
  assert.equal(closed.ok, false, "a closed terminal counts as no");
});

test("confirmPlaintext: non-interactive without explicit consent throws ConfirmationRequired", async () => {
  const stub = new PassThrough(); // no isTTY => non-interactive
  await assert.rejects(
    () => confirmPlaintext("plaintext export", { confirmed: false, question: "q? ", input: stub }),
    (err: unknown) => err instanceof ConfirmationRequired && /non-interactive/.test((err as Error).message),
  );
  assert.equal(await confirmPlaintext("plaintext export", { confirmed: true, question: "q? " }), true, "--yes bypasses the prompt");
});

// ---------- CLI cookies --reveal ----------

test("cli cookies --reveal: refused in a non-interactive session — nothing hits stdout", async () => {
  const home = tempDir("rc-b17-home-");
  const fakeHome = tempDir("rc-b17-browser-");
  try {
    seedFirefox(fakeHome);
    const r = await runCli(["cookies", "--browser", "firefox", "--domain", "example.com", "--reveal"], home, fakeHome);
    assert.equal(r.status, 2, r.err);
    assert.ok(r.err.includes("non-interactive"), "the refusal explains why");
    assert.ok(!r.out.includes(SECRET), "no cookie value reached stdout");
    assert.equal(readAudit(home).filter((e) => e.event === "cookie-export").length, 0, "no reveal audit — nothing was revealed");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("cli cookies: default output masks values with length fingerprints", async () => {
  const home = tempDir("rc-b17-home-");
  const fakeHome = tempDir("rc-b17-browser-");
  try {
    seedFirefox(fakeHome);
    const r = await runCli(["cookies", "--browser", "firefox", "--domain", "example.com"], home, fakeHome);
    assert.equal(r.status, 0, r.err);
    assert.ok(!r.out.includes(SECRET), "values stay masked");
    assert.ok(r.out.includes("redacted(len="), "fingerprints replace values");
    assert.ok(!JSON.stringify(readAudit(home)).includes(SECRET), "audit never stores values");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("cli cookies --reveal --yes: explicit consent reveals, warns, and writes the cookie-export audit", async () => {
  const home = tempDir("rc-b17-home-");
  const fakeHome = tempDir("rc-b17-browser-");
  try {
    seedFirefox(fakeHome);
    const r = await runCli(["cookies", "--browser", "firefox", "--domain", "example.com", "--reveal", "--yes"], home, fakeHome);
    assert.equal(r.status, 0, r.err);
    assert.ok(r.out.includes(SECRET), "--yes is the user's explicit consent");
    assert.ok(r.err.includes("PLAINTEXT"), "loud stderr warning accompanies the reveal");
    const events = readAudit(home).filter((e) => e.event === "cookie-export");
    assert.equal(events.length, 1, "cookie-export is audited");
    assert.ok(events[0]?.detail?.includes("values revealed"));
    assert.ok(!JSON.stringify(events).includes(SECRET), "the audit carries no values");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

// ---------- CLI export ----------

test("cli export: refuses without --confirm", async () => {
  const home = tempDir("rc-b17-home-");
  const fakeHome = tempDir("rc-b17-browser-");
  try {
    seedFirefox(fakeHome);
    const r = await runCli(["export", "--browser", "firefox", "--domain", "example.com", "--output", join(home, "x.json")], home, fakeHome);
    assert.equal(r.status, 2, r.err);
    assert.ok(r.err.includes("--confirm"));
    assert.ok(!existsSync(join(home, "x.json")), "nothing written");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("cli export: a plaintext export needs the user's confirmation in a non-interactive session", async () => {
  const home = tempDir("rc-b17-home-");
  const fakeHome = tempDir("rc-b17-browser-");
  const out = join(home, "export.json");
  try {
    seedFirefox(fakeHome);
    const r = await runCli(["export", "--browser", "firefox", "--domain", "example.com", "--output", out, "--confirm"], home, fakeHome);
    assert.equal(r.status, 2, r.err);
    assert.ok(r.err.includes("non-interactive"));
    assert.ok(r.err.includes("--yes"));
    assert.ok(!existsSync(out), "no plaintext file left on disk");
    assert.equal(readAudit(home).filter((e) => e.event === "export").length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("cli export --confirm --yes: writes a plaintext file, audits it, keeps values off stdout", async () => {
  const home = tempDir("rc-b17-home-");
  const fakeHome = tempDir("rc-b17-browser-");
  const out = join(home, "export.json");
  try {
    seedFirefox(fakeHome);
    const r = await runCli(["export", "--browser", "firefox", "--domain", "example.com", "--output", out, "--confirm", "--yes"], home, fakeHome);
    assert.equal(r.status, 0, r.err);
    assert.ok(existsSync(out), "the export file is written");
    assert.ok(readFileSync(out, "utf8").includes(SECRET), "values are in the file the user asked for");
    assert.ok(!r.out.includes(SECRET), "but not echoed to stdout/transcript");
    const events = readAudit(home).filter((e) => e.event === "export");
    assert.equal(events.length, 1, "export is audited");
    assert.ok(r.out.includes("plaintext JSON"));
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("cli export with a passphrase: encryption is its own consent — no prompt, no plaintext on disk", async () => {
  const home = tempDir("rc-b17-home-");
  const fakeHome = tempDir("rc-b17-browser-");
  const out = join(home, "export.enc.json");
  try {
    seedFirefox(fakeHome);
    const r = await runCli(["export", "--browser", "firefox", "--domain", "example.com", "--output", out, "--confirm", "--passphrase", "synthetic-passphrase"], home, fakeHome);
    assert.equal(r.status, 0, r.err);
    const text = readFileSync(out, "utf8");
    assert.ok(!text.includes(SECRET), "the sealed file holds no plaintext");
    const events = readAudit(home).filter((e) => e.event === "export");
    assert.equal(events.length, 1);
    assert.ok(events[0]?.detail?.includes("encrypted"));
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

// ---------- real PTY: the interactive prompt end to end (skipped where `script` is unusable) ----------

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

const PTY_ARGS = `${process.execPath} ${CLI} cookies --browser firefox --domain example.com`;

test("cli cookies --reveal in a real TTY: prompts, 'no' aborts cleanly, 'yes' reveals", { skip: !ptyUsable() && "`script` PTY helper unavailable" }, async () => {
  const homeNo = tempDir("rc-b17-home-");
  const homeYes = tempDir("rc-b17-home-");
  const fakeHome = tempDir("rc-b17-browser-");
  try {
    seedFirefox(fakeHome);
    const no = await runInPty(`${PTY_ARGS} --reveal`, homeNo, fakeHome, "no");
    assert.equal(no.status, 0, "declining is not an error");
    assert.ok(no.out.includes("Type 'yes' to confirm"), "the prompt is shown");
    assert.ok(no.out.includes("aborted — no cookie values were revealed"));
    assert.ok(!no.out.includes(SECRET), "declining reveals nothing");

    const yes = await runInPty(`${PTY_ARGS} --reveal`, homeYes, fakeHome, "yes");
    assert.equal(yes.status, 0);
    assert.ok(yes.out.includes(SECRET), "typing yes reveals");
    assert.equal(readAudit(homeYes).filter((e) => e.event === "cookie-export").length, 1);
  } finally {
    rmSync(homeNo, { recursive: true, force: true });
    rmSync(homeYes, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
