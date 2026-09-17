import test from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  matchDomainPattern, evaluate, normalizePolicy, createScopedToken, hashToken,
  type Policy,
} from "../src/policy.ts";
import { pathMatch, redactSensitiveValues } from "../src/httpproxy.ts";
import { AuditLog, sanitizeUrl } from "../src/audit.ts";
import { parseLogRecords, scanLocalStorage } from "../src/localstorage.ts";
import { encryptStore, decryptStore, encryptWithPassphrase, decryptWithPassphrase, type StoreEntry, type EncryptedFile } from "../src/portablestore.ts";
import { evaluateCheck } from "../src/sessioncheck.ts";
import type { ProxyResponse } from "../src/httpproxy.ts";
import { mkdirSync } from "node:fs";

test("policy: site-level domain patterns", () => {
  assert.equal(matchDomainPattern("github.com", "github.com"), true);
  assert.equal(matchDomainPattern("github.com", "api.github.com"), true);
  assert.equal(matchDomainPattern("*.github.com", "api.github.com"), true);
  assert.equal(matchDomainPattern("github.com", "notgithub.com"), false);
  assert.equal(matchDomainPattern("github.com", "evil-github.com"), false);
});

function policyOf(patch: Partial<Policy>): Policy {
  return normalizePolicy({ version: 1, default: "allow", deny: [], allow: [], tokens: [], ...patch });
}

test("policy: deny beats allow and default", () => {
  const p = policyOf({ deny: ["bank.com"], allow: ["github.com"], default: "deny" });
  assert.equal(evaluate(p, "admin-token", true, "bank.com").verdict, "deny");
  assert.equal(evaluate(p, "admin-token", true, "github.com").verdict, "allow");
  assert.equal(evaluate(p, "admin-token", true, "unknown.org").verdict, "deny", "default deny");
});

test("policy: scoped token restricted to its patterns; admin bypasses", () => {
  const token = "rct_scoped";
  const p = policyOf({ tokens: [{ name: "ci", tokenHash: hashToken(token), domains: ["api.example.com"] }] });
  assert.equal(evaluate(p, token, false, "api.example.com").verdict, "allow");
  assert.equal(evaluate(p, token, false, "other.com").verdict, "deny");
  assert.equal(evaluate(p, "totally-unknown", false, "api.example.com").verdict, "deny", "unknown token denied even when default allow");
  assert.equal(evaluate(p, "admin-token", true, "anything.net").verdict, "allow");
});

test("policy: createScopedToken stores hash only", () => {
  const { policy, token } = createScopedToken(policyOf({}), "ci", ["a.com"]);
  assert.equal(token.startsWith("rct_"), true);
  assert.equal(policy.tokens[0]?.tokenHash, hashToken(token));
  assert.equal(policy.tokens[0]?.tokenHash.includes(token), false);
  assert.throws(() => createScopedToken(policy, "ci", ["a.com"]), /already exists/);
});

test("RFC 6265 path-match for send decisions", () => {
  assert.equal(pathMatch("/", "/anything"), true);
  assert.equal(pathMatch("/app", "/app"), true);
  assert.equal(pathMatch("/app", "/app/sub"), true);
  assert.equal(pathMatch("/app", "/apple"), false, "prefix must end at a slash boundary");
  assert.equal(pathMatch("/app/", "/app/sub"), true);
});

test("response redaction masks sensitive JSON keys only", () => {
  const body = JSON.stringify({
    user: "octocat",
    access_token: "SECRET_JWT",
    nested: { api_key: "KEY123", note: "fine" },
    list: [{ password: "p@ss" }],
  });
  const out = JSON.parse(redactSensitiveValues(body, "application/json") ?? "{}");
  assert.equal(out.user, "octocat");
  assert.equal(out.access_token, "[redacted]");
  assert.equal(out.nested.api_key, "[redacted]");
  assert.equal(out.nested.note, "fine");
  assert.equal(out.list[0].password, "[redacted]");
  // non-JSON passes through untouched
  assert.equal(redactSensitiveValues("plain text", "text/plain"), "plain text");
  // invalid JSON untouched
  assert.equal(redactSensitiveValues("{oops", "application/json"), "{oops");
});

test("audit log strips URL query and rotates", () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-"));
  try {
    // v2 records carry prev/hash (~300B each): 500 rotates once after the
    // second write while keeping all three records across .log.1 + .log
    const log = new AuditLog({ file: join(dir, "audit.log"), maxBytes: 500 });
    log.write({ event: "request", tokenFp: "fp123", url: "https://secret.example/path?token=TOPSECRET", method: "GET", status: 200, cookieCount: 2, setCookieCount: 0, elapsedMs: 1 });
    log.write({ event: "request", tokenFp: "fp123", url: "https://secret.example/path2?x=1", method: "GET", status: 200, cookieCount: 1, setCookieCount: 0, elapsedMs: 1 });
    log.write({ event: "request", tokenFp: "fp123", url: "https://secret.example/path3", method: "GET", status: 200, cookieCount: 1, setCookieCount: 0, elapsedMs: 1 });
    const events = log.read();
    assert.equal(events.length, 3);
    assert.equal(events[0]?.host, "secret.example");
    assert.equal(events[0]?.path, "/path");
    assert.equal(JSON.stringify(events).includes("TOPSECRET"), false, "query never persisted");
    assert.equal(JSON.stringify(log.read()).includes("token=TOPSECRET"), false);
    // rotation: 200-byte max exceeded after 2 writes -> audit.log.1 exists
    assert.equal(existsSync(join(dir, "audit.log.1")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizeUrl handles malformed input", () => {
  assert.deepEqual(sanitizeUrl("not a url"), {});
  assert.deepEqual(sanitizeUrl("https://a.com/b?c=d"), { host: "a.com", path: "/b" });
});

test("portable store: master-key round trip + passphrase export format", () => {
  const master = Buffer.alloc(32, 3);
  const entries: StoreEntry[] = [{
    host: ".example.com", name: "sid", value: "SECRET_VALUE", path: "/",
    secure: true, httpOnly: true, expiresAt: "2030-01-01T00:00:00.000Z",
    importedFrom: "chrome/Default", importedAt: "2026-01-01T00:00:00.000Z",
  }];
  const enc = encryptStore(entries, master);
  assert.equal(decryptStore(enc, master)[0]?.value, "SECRET_VALUE");
  // wrong key must fail (GCM auth)
  assert.throws(() => decryptStore(enc, Buffer.alloc(32, 4)));

  const exported = encryptWithPassphrase(entries, "hunter2");
  assert.equal(decryptWithPassphrase(exported as EncryptedFile, "hunter2")[0]?.value, "SECRET_VALUE");
  assert.throws(() => decryptWithPassphrase(exported as EncryptedFile, "wrong"));
});

test("session check: tri-state and rule evaluation", () => {
  const response = (status: number, body: string): ProxyResponse => ({
    url: "https://x/", status, statusText: "", headers: {}, setCookieCount: 0,
    contentType: "application/json", body, bodyBase64: null, bytes: body.length,
    cookiesInjected: [], redirectChain: [], truncated: false, elapsedMs: 1,
    redactedOccurrences: 0,
  });
  // no rules -> null
  assert.equal(evaluateCheck(response(200, "hello"), {}).loggedIn, null);
  // status + indicator
  const ok = evaluateCheck(response(200, 'welcome back, octocat'), { expectStatus: 200, indicators: ["octocat"] });
  assert.equal(ok.loggedIn, true);
  const bad = evaluateCheck(response(200, 'please sign in'), { expectStatus: 200, indicators: ["octocat"] });
  assert.equal(bad.loggedIn, false);
  assert.deepEqual(bad.failed, ["indicator:octocat"]);
  const notRule = evaluateCheck(response(200, "please sign in"), { notIndicators: ["sign in"] });
  assert.equal(notRule.loggedIn, false);
});

test("localStorage: parses a handcrafted leveldb log (utf16 values, crc-checked)", () => {
  function varint(n: number): Buffer {
    const out: number[] = [];
    let v = n;
    while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
    out.push(v);
    return Buffer.from(out);
  }
  // A log record payload is a WriteBatch: 12B header (seq + count) then
  // type(0x01) + varint klen + internal-key + varint vlen + value.
  function record(userKey: Buffer, value: Buffer, seq: number): Buffer {
    const internal = Buffer.concat([userKey, (() => {
      const trailer = Buffer.alloc(8);
      trailer.writeUInt32LE(seq, 0);
      trailer.writeUInt32LE(0, 4);
      return trailer;
    })()]);
    const count = Buffer.alloc(12);
    count.writeUInt32LE(seq, 0);
    count.writeUInt32LE(1, 8);
    const entry = Buffer.concat([
      Buffer.from([0x01]),
      varint(internal.length), internal,
      varint(value.length), value,
    ]);
    const payload = Buffer.concat([count, entry]);
    const header = Buffer.alloc(7);
    const c = crc32(payload) >>> 0;
    const masked = (((c >> 15) | (c << 17)) + 0xa282ead8) >>> 0;
    header.writeUInt32LE(masked, 0);
    header.writeUInt16LE(payload.length, 4);
    header.writeUInt8(1, 6); // FULL
    return Buffer.concat([header, payload]);
  }
  function internalKey(origin: string, key: string): Buffer {
    return Buffer.concat([Buffer.from("_" + origin), Buffer.from([0]), Buffer.from([1]), Buffer.from(key, "utf8")]);
  }
  function utf16Value(s: string): Buffer {
    const b = Buffer.from(s, "utf16le");
    return Buffer.concat([Buffer.from([0x01]), b]);
  }

  const dir = mkdtempSync(join(tmpdir(), "ls-test-"));
  try {
    const ldb = join(dir, "Default", "Local Storage", "leveldb");
    mkdirSync(ldb, { recursive: true });
    const payload = Buffer.concat([
      record(internalKey("https://example.com", "auth_token"), utf16Value("LS_SECRET"), 100),
      record(internalKey("https://example.com", "theme"), Buffer.concat([Buffer.from([0x00]), Buffer.from("dark")]), 101),
      record(internalKey("https://other.com", "auth_token"), utf16Value("WRONG_SITE"), 102),
    ]);
    writeFileSync(join(ldb, "000003.log"), payload);

    const { keys } = scanLocalStorage(dir, "https://example.com");
    const token = keys.find((k) => k.key === "auth_token");
    assert.ok(token, "auth_token found");
    assert.equal(token.value, "LS_SECRET", "utf16 value decoded");
    assert.equal(token.origin, "https://example.com");
    assert.equal(keys.find((k) => k.key === "theme")?.value, "dark");
    assert.equal(keys.find((k) => k.key === "auth_token" && k.origin.includes("other.com")), undefined, "other site filtered");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
