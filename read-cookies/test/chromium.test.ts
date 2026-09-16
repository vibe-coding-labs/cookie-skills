import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCipheriv, createHash } from "node:crypto";
import { deriveKey } from "../src/crypto.ts";
import { extractChromiumCookies, countChromiumCookiesMatching } from "../src/chromium.ts";
import type { BrowserDef } from "../src/browsers.ts";
import type { ExtractOptions } from "../src/types.ts";

const CBC_IV = Buffer.alloc(16, 0x20);
const SECRET = "synthetic-keychain-secret";

/**
 * Build a synthetic Chromium profile: real Cookies.sqlite schema (Chrome 130+
 * era, schema 24) with values sealed by the real v10 pipeline, including the
 * SHA256(host_key) plaintext prefix. Together with a secret getter injected
 * into extractChromiumCookies this exercises the full extraction path — SQL,
 * row mapping, bigint timestamps, version dispatch, decryption, hash strip —
 * everything except the live Keychain read.
 */
function seedProfile(userDataDir: string, rows: { host: string; name: string; value: string; expiresDays: number; secure: number }[]): void {
  const profileDir = join(userDataDir, "Default", "Network");
  mkdirSync(profileDir, { recursive: true });
  const db = new DatabaseSync(join(profileDir, "Cookies"));
  db.exec(`CREATE TABLE cookies (
    creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,
    path TEXT NOT NULL, expires_utc INTEGER NOT NULL, is_secure INTEGER NOT NULL, is_httponly INTEGER NOT NULL,
    last_access_utc INTEGER NOT NULL, has_expires INTEGER NOT NULL DEFAULT 1, is_persistent INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 1, encrypted_value BLOB DEFAULT x'', samesite INTEGER NOT NULL DEFAULT -1,
    source_scheme INTEGER NOT NULL DEFAULT 0, source_port INTEGER NOT NULL DEFAULT -1,
    UNIQUE(host_key, name, path));`);
  const key = deriveKey(SECRET);
  const insert = db.prepare(`INSERT INTO cookies
    (creation_utc, host_key, name, value, path, expires_utc, is_secure, is_httponly, last_access_utc, encrypted_value, samesite)
    VALUES (?, ?, ?, '', '/', ?, ?, ?, ?, ?, 1)`);
  const nowUs = (Date.now() + 11644473600000) * 1000; // ms since 1601 -> µs (safe: date math first)
  for (const row of rows) {
    const plain = Buffer.concat([createHash("sha256").update(row.host).digest(), Buffer.from(row.value, "utf8")]);
    const cipher = createCipheriv("aes-128-cbc", key, CBC_IV);
    const blob = Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()]);
    const expiresUs = row.expiresDays === 0 ? 0 : nowUs + row.expiresDays * 86400 * 1_000_000;
    insert.run(nowUs, row.host, row.name, expiresUs, row.secure, 1, nowUs, blob);
  }
  db.close();
}

function optionsFor(patch: Partial<ExtractOptions> = {}): ExtractOptions {
  return { domains: [], names: [], profiles: [], includeExpired: false, limit: 1000, redact: false, ...patch };
}

function fakeBrowser(userDataDir: string): BrowserDef {
  return { key: "chrome", name: "Synthetic Chrome", kind: "chromium", userDataDir, keychainAccount: "Chrome", keychainService: "Chrome" };
}

const injectedSecret = async (): Promise<Buffer> => Buffer.from(SECRET, "utf8");

test("full chromium pipeline decrypts a synthetic Chrome 130+ profile", async () => {
  const dir = mkdtempSync(join(tmpdir(), "synthetic-chrome-"));
  try {
    seedProfile(dir, [
      { host: "github.com", name: "logged_in", value: "yes-✓-unicode", expiresDays: 30, secure: 1 },
      { host: ".example.com", name: "sid", value: "abc123", expiresDays: 1, secure: 0 },
      { host: "expired.org", name: "old", value: "stale", expiresDays: -1, secure: 0 },
    ]);
    const { cookies, errors } = await extractChromiumCookies(fakeBrowser(dir), optionsFor(), injectedSecret);
    assert.deepEqual(errors, []);
    assert.equal(cookies.length, 2, "expired cookie filtered");

    const loggedIn = cookies.find((c) => c.name === "logged_in");
    assert.ok(loggedIn, "logged_in present");
    assert.equal(loggedIn.value, "yes-✓-unicode", "decrypted value with SHA256(host) prefix stripped");
    assert.equal(loggedIn.host, "github.com");
    assert.equal(loggedIn.secure, true);
    assert.equal(loggedIn.httpOnly, true);
    assert.equal(loggedIn.profile, "Default");
    assert.ok(loggedIn.createdAt !== null && loggedIn.createdAt!.startsWith(new Date().getUTCFullYear().toString()), "creation_utc parsed");
    assert.ok(loggedIn.expiresAt !== null, "future expiry parsed");

    // Domain suffix matching: ".example.com" host matches "example.com".
    const { cookies: byDomain } = await extractChromiumCookies(fakeBrowser(dir), optionsFor({ domains: ["example.com"] }), injectedSecret);
    assert.equal(byDomain.length, 1);
    assert.equal(byDomain[0]?.name, "sid");

    // Name filter.
    const { cookies: byName } = await extractChromiumCookies(fakeBrowser(dir), optionsFor({ names: ["logged_in"] }), injectedSecret);
    assert.equal(byName.length, 1);
    assert.equal(byName[0]?.value, "yes-✓-unicode");

    // Count path agrees and never needs the secret.
    const { count } = await countChromiumCookiesMatching(fakeBrowser(dir), optionsFor());
    assert.equal(count, 2);

    // limit trims to the newest entries.
    const { cookies: limited } = await extractChromiumCookies(fakeBrowser(dir), optionsFor({ limit: 1 }), injectedSecret);
    assert.equal(limited.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractor reports a clean error when the secret is unavailable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "synthetic-chrome-"));
  try {
    seedProfile(dir, [{ host: "github.com", name: "logged_in", value: "yes", expiresDays: 30, secure: 1 }]);
    const failing = async (): Promise<Buffer> => {
      throw new Error("user denied the keychain prompt");
    };
    const { cookies, errors } = await extractChromiumCookies(fakeBrowser(dir), optionsFor(), failing);
    assert.equal(cookies.length, 0, "no values without the secret");
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? "", /decryption skipped — user denied/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
