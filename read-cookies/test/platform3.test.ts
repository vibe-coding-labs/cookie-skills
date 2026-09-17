import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { appendHistory, loadHistory, runJob, saveHistory, shouldAlert, type KeepaliveAlertConfig, type KeepaliveHistoryEntry, type KeepaliveJob } from "../src/keepalive.ts";
import { importEntries, listStores, mergeEntries, saveStore, storeFilePath, loadStore, type StoreEntry } from "../src/portablestore.ts";
import { extractFirefoxCookies } from "../src/firefox.ts";
import { decodeBinaryCookiesPartial } from "../src/binarycookies.ts";
import type { BrowserDef } from "../src/browsers.ts";

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "rc-batch3-"));
}

// ---------- keepalive v2 ----------

function job(patch: Partial<KeepaliveJob> = {}): KeepaliveJob {
  return { name: "github", url: "https://github.com/", browser: "all", intervalMinutes: 30, ...patch };
}

test("shouldAlert pages on transition and every Nth consecutive failure", () => {
  const failing = (n: number): KeepaliveJob => job({ consecutiveErrors: n });
  assert.equal(shouldAlert(failing(0)), false, "healthy job never alerts");
  assert.equal(shouldAlert(failing(1)), true, "ok->fail transition alerts");
  assert.equal(shouldAlert(failing(2), { alertEvery: 5 }), false);
  assert.equal(shouldAlert(failing(5), { alertEvery: 5 }), true, "every 5th consecutive failure re-alerts");
  assert.equal(shouldAlert(failing(10), { alertEvery: 5 }), true);
  assert.equal(shouldAlert(failing(3), { alertEvery: 1 }), true, "alertEvery=1 alerts on every failure");
});

test("history ring buffer caps per job and keeps newest last", () => {
  let history: Record<string, KeepaliveHistoryEntry[]> = {};
  for (let i = 0; i < 60; i++) {
    history = appendHistory(history, { ts: `t${i}`, job: "a", status: "ok", loggedIn: true, durationMs: i, detail: "" });
  }
  history = appendHistory(history, { ts: "t-x", job: "b", status: "fail", loggedIn: false, durationMs: 1, detail: "indicator missing" });
  const ringA = history["a"] ?? [];
  assert.equal(ringA.length, 50, "ring cap enforced per job");
  assert.equal(ringA[ringA.length - 1]?.ts, "t59", "newest entry kept, oldest dropped");
  assert.equal(history["b"]?.length, 1);
});

test("runJob records duration and history entry; scheduler file format round-trips", async () => {
  const dir = tempHome();
  try {
    const historyFile = join(dir, "keepalive-history.json");
    const j = job({ name: "local", url: "http://127.0.0.1:1/unreachable" });
    const { result, job: updated, durationMs } = await runJob(j);
    assert.equal(result.loggedIn, null);
    assert.equal(updated.lastStatus, "error");
    assert.ok(durationMs >= 0);
    saveHistory(appendHistory(loadHistory(historyFile), {
      ts: updated.lastRunAt ?? "", job: updated.name, status: updated.lastStatus ?? "error",
      loggedIn: result.loggedIn, durationMs, detail: result.failed.join(", "),
    }), historyFile);
    const loaded = loadHistory(historyFile);
    assert.equal(loaded["local"]?.length, 1);
    assert.equal(loaded["local"]?.[0]?.status, "error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sendAlert delivers JSON payload to a command and reports failures", async () => {
  const dir = tempHome();
  try {
    const outFile = join(dir, "alert.json");
    const alert: KeepaliveAlertConfig = { command: ["node", "-e", `const fs=require("fs");fs.writeFileSync(${JSON.stringify(outFile)},fs.readFileSync(0,"utf8"))`] };
    const payload: KeepaliveHistoryEntry = { ts: "t", job: "a", status: "fail", loggedIn: false, durationMs: 5, detail: "down" };
    assert.equal(await (await import("../src/keepalive.ts")).sendAlert(alert, payload), null);
    assert.equal(JSON.parse(readFileSync(outFile, "utf8")).job, "a");
    const failing: KeepaliveAlertConfig = { command: ["node", "-e", "process.exit(3)"] };
    const err = await (await import("../src/keepalive.ts")).sendAlert(failing, payload);
    assert.ok(err !== null && err.includes("exited 3"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- portable store v2 ----------

function entry(host: string, name: string, value: string): StoreEntry {
  return { host, name, value, path: "/", secure: false, httpOnly: true, expiresAt: null, importedFrom: "test", importedAt: "2026-01-01T00:00:00.000Z" };
}

test("mergeEntries implements skip and replace policies", () => {
  const existing = [entry(".a.com", "sid", "old"), entry(".b.com", "sid", "keep")];
  const incoming = [entry(".a.com", "sid", "new"), entry(".c.com", "sid", "fresh")];
  const skip = mergeEntries(existing, incoming, "skip");
  assert.deepEqual({ added: skip.added, replaced: skip.replaced, skipped: skip.skipped }, { added: 1, replaced: 0, skipped: 1 });
  assert.equal(skip.result.find((e) => e.host === ".a.com")?.value, "old", "skip: existing wins");
  assert.equal(skip.result.find((e) => e.host === ".c.com")?.value, "fresh");
  const replace = mergeEntries(existing, incoming, "replace");
  assert.deepEqual({ added: replace.added, replaced: replace.replaced, skipped: replace.skipped }, { added: 1, replaced: 1, skipped: 0 });
  assert.equal(replace.result.find((e) => e.host === ".a.com")?.value, "new", "replace: imported wins");
});

test("importEntries persists with the chosen mode into named stores", () => {
  const dir = tempHome();
  const prevHome = process.env.READ_COOKIES_HOME;
  process.env.READ_COOKIES_HOME = dir;
  const key = Buffer.alloc(32, 7); // explicit test key — never touch the Keychain
  try {
    saveStore([entry(".a.com", "sid", "old")], storeFilePath(), key);
    const first = importEntries([entry(".a.com", "sid", "new"), entry(".b.com", "sid", "x")], { file: storeFilePath(), mode: "skip", masterKey: key });
    assert.deepEqual(first, { added: 1, replaced: 0, skipped: 1 });
    const second = importEntries([entry(".a.com", "sid", "newer")], { file: storeFilePath(), mode: "replace", masterKey: key });
    assert.deepEqual(second, { added: 0, replaced: 1, skipped: 0 });
    assert.equal(loadStore(storeFilePath(), key).find((e) => e.host === ".a.com")?.value, "newer");

    // named store is a separate encrypted file
    importEntries([entry(".work.com", "sid", "w")], { file: storeFilePath("work"), mode: "skip", masterKey: key });
    assert.equal(loadStore(storeFilePath("work"), key).length, 1);
    const stores = listStores().map((st) => st.name);
    console.error("DEBUG files:", readdirSync(dir), "env:", process.env.READ_COOKIES_HOME, "stores:", JSON.stringify(stores));
    assert.ok(stores.includes("default"));
    assert.ok(stores.includes("work"));
    assert.throws(() => storeFilePath("../evil"), /invalid store name/);
  } finally {
    if (prevHome === undefined) delete process.env.READ_COOKIES_HOME;
    else process.env.READ_COOKIES_HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- reader tolerance ----------

test("firefox reader extracts from a schema missing sameSite/creationTime and skips garbage files", () => {
  const dir = tempHome();
  try {
    const profileDir = join(dir, "xxxxxxxx.default");
    mkdirSync(profileDir, { recursive: true });
    const db = new DatabaseSync(join(profileDir, "cookies.sqlite"));
    // old schema: no sameSite, no creationTime
    db.exec("CREATE TABLE moz_cookies (id INTEGER PRIMARY KEY, name TEXT, value TEXT, host TEXT, path TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER)");
    db.prepare("INSERT INTO moz_cookies (name, value, host, path, expiry, isSecure, isHttpOnly) VALUES (?, ?, ?, ?, ?, ?, ?)").run("sid", "v1", ".example.com", "/", 4102444800, 1, 1);
    db.close();
    const browser = { key: "firefox", name: "Firefox", kind: "firefox", userDataDir: dir } as unknown as BrowserDef;
    const { cookies, errors } = extractFirefoxCookies(browser, { domains: [], names: [], profiles: [], includeExpired: false, limit: 0, redact: false });
    assert.equal(errors.length, 0);
    assert.equal(cookies.length, 1);
    assert.equal(cookies[0]?.name, "sid");
    assert.equal(cookies[0]?.sameSite, "unspecified", "missing sameSite degrades to unspecified");
    assert.equal(cookies[0]?.createdAt, null, "missing creationTime degrades to null");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("firefox reader reports corrupt DB files as profile errors without throwing", () => {
  const dir = tempHome();
  try {
    const profileDir = join(dir, "broken.default");
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, "cookies.sqlite"), Buffer.from("this is not a sqlite database at all"));
    const browser = { key: "firefox", name: "Firefox", kind: "firefox", userDataDir: dir } as unknown as BrowserDef;
    const { cookies, errors } = extractFirefoxCookies(browser, { domains: [], names: [], profiles: [], includeExpired: false, limit: 0, redact: false });
    assert.equal(cookies.length, 0);
    assert.equal(errors.length, 1);
    assert.ok(errors[0]?.includes("broken.default"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("binarycookies partial decode keeps healthy pages and reports broken ones", () => {
  const validPageCookie = { domain: ".healthy.com", name: "sid", path: "/", value: "v", flags: 0, expires: 4102444800, creation: 4000000000 };
  // Build a two-page file by hand: reuse the single-page builder layout.
  const u32be = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0, 0); return b; };
  const u32le = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
  const f64le = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeDoubleLE(n, 0); return b; };
  const cstr = (s: string): Buffer => Buffer.concat([Buffer.from(s, "utf8"), Buffer.from([0x00])]);

  const makePage = (c: { domain: string; name: string; path: string; value: string }): Buffer => {
    const domain = cstr(c.domain), name = cstr(c.name), path = cstr(c.path), value = cstr(c.value);
    const headerSize = 4 * 10 + 8 + 8;
    const domainOffset = headerSize, nameOffset = domainOffset + domain.length;
    const pathOffset = nameOffset + name.length, valueOffset = pathOffset + path.length;
    const size = valueOffset + value.length;
    const rec = Buffer.concat([
      u32le(size), u32le(0), u32le(0), u32le(0),
      u32le(domainOffset), u32le(nameOffset), u32le(pathOffset), u32le(valueOffset), u32le(0), u32le(0),
      f64le(4102444800), f64le(4000000000), domain, name, path, value,
    ]);
    const parts: Buffer[] = [Buffer.from([0x00, 0x00, 0x01, 0x00]), u32le(1)];
    let offset = 4 + 4 + 4 + 4;
    parts.push(u32le(offset));
    offset += rec.length;
    parts.push(u32le(0), rec);
    return Buffer.concat(parts);
  };

  const goodPage = makePage(validPageCookie);
  const badPage = Buffer.from([0x00, 0x00, 0x02, 0x00, 1, 2, 3, 4]); // wrong tag -> page error
  const buf = Buffer.concat([Buffer.from("cook", "utf8"), u32be(2), u32be(goodPage.length), u32be(badPage.length), goodPage, badPage]);
  const { cookies, errors } = decodeBinaryCookiesPartial(buf);
  assert.equal(cookies.length, 1, "healthy page still decoded");
  assert.equal(cookies[0]?.domain, ".healthy.com");
  assert.equal(errors.length, 1);
  assert.ok(errors[0]?.startsWith("page 2/2:"));

  // fully truncated file: partial decode still surfaces whatever the header declared
  const trunc = Buffer.concat([Buffer.from("cook", "utf8"), u32be(1), u32be(goodPage.length)]);
  const t = decodeBinaryCookiesPartial(trunc);
  assert.equal(t.errors.length, 1);
  assert.equal(t.cookies.length, 0);
});
