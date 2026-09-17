import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createScopedToken,
  evaluate,
  matchPathPattern,
  savePolicy,
  validatePolicy,
  watchPolicy,
  type Policy,
} from "../src/policy.ts";
import { startServer } from "../src/server.ts";
import { crc32c, readSsTable } from "../src/sstable.ts";
import { scanLocalStorage, readLocalStorageValue } from "../src/localstorage.ts";
import { executeProxiedRequest } from "../src/httpproxy.ts";

const ADMIN = "admin-token-0123456789abcdef";
const emptyGatherer = async () => ({ entries: [] });

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "rc-batch6-"));
}

// ---------- policy v3: path patterns ----------

test("matchPathPattern: prefix, exact, wildcard and slash normalization", () => {
  assert.equal(matchPathPattern("/api/*", "/api/users/1"), true);
  assert.equal(matchPathPattern("/api/*", "/api"), true, "bare prefix matches too");
  assert.equal(matchPathPattern("/api/*", "/apix"), false, "no partial-segment match");
  assert.equal(matchPathPattern("/api/*", "/api/"), true, "trailing slash normalized");
  assert.equal(matchPathPattern("/health", "/health"), true);
  assert.equal(matchPathPattern("/health", "/health/x"), false, "exact pattern is exact");
  assert.equal(matchPathPattern("*", "/anything/at/all"), true);
  assert.equal(matchPathPattern("/*", "/anything"), true);
  assert.equal(matchPathPattern("/", "/"), true);
});

function basePolicy(): Policy {
  return { version: 1, default: "deny", deny: [], allow: [], routes: [], tokens: [] };
}

test("routes override the default verdict for matching host+path", () => {
  const policy: Policy = {
    ...basePolicy(),
    routes: [{ pattern: "api.example.com", paths: ["/public/*"], verdict: "allow" }],
  };
  // default deny: /private stays denied, /public passes without any token scope
  assert.equal(evaluate(policy, "rct_none", true, "api.example.com", "/private/secret").verdict, "deny");
  assert.equal(evaluate(policy, "rct_none", true, "api.example.com", "/public/info").verdict, "allow");
  // other hosts unaffected
  assert.equal(evaluate(policy, "rct_none", true, "other.example.com", "/public/info").verdict, "deny");
});

test("token path scope: scoped token limited to matching paths", () => {
  const base = basePolicy();
  const { policy, token } = createScopedToken(base, "readonly", ["api.example.com"], { paths: ["/api/*"] });
  assert.equal(evaluate(policy, token, false, "api.example.com", "/api/users").verdict, "allow");
  const denied = evaluate(policy, token, false, "api.example.com", "/admin/delete");
  assert.equal(denied.verdict, "deny");
  assert.ok(denied.reason.includes("outside scope of token"));
});

test("validatePolicy checks routes and token path shapes", () => {
  const errors = validatePolicy({
    ...basePolicy(),
    routes: [{ pattern: "", paths: [], verdict: "maybe" }],
    tokens: [{ name: "t", tokenHash: "a".repeat(64), domains: [], paths: [] }],
  });
  assert.ok(errors.some((e) => e.includes("routes[0]: pattern")));
  assert.ok(errors.some((e) => e.includes("routes[0]: paths")));
  assert.ok(errors.some((e) => e.includes("routes[0]: verdict")));
  assert.ok(errors.some((e) => e.includes("tokens[0]: paths")));
});

// ---------- policy hot reload ----------

test("watchPolicy reloads on file change and survives corrupt intermediate states", async () => {
  const dir = tempDir();
  const file = join(dir, "policy.json");
  const initial: Policy = { version: 1, default: "deny", deny: [], allow: [], tokens: [] };
  savePolicy(initial, file);
  const seen: string[] = [];
  const stop = watchPolicy(file, (p) => seen.push(p.default), 50);
  try {
    await new Promise((r) => setTimeout(r, 120));
    savePolicy({ ...initial, default: "allow" }, file);
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(seen.includes("allow"), "onChange fired with the new policy");

    // corrupt write: the watcher must keep the previous policy in force
    writeFileSync(file, "{not json", "utf8");
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(seen.every((d) => d === "allow" || d === "deny"), "no crash on corrupt content");

    // a valid save after the corrupt one still reloads
    savePolicy({ ...initial, default: "deny" }, file);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(seen.includes("deny"));
  } finally {
    stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server picks up a policy hot reload without restart (path route)", async () => {
  const dir = tempDir();
  const policyFile = join(dir, "policy.json");
  const upstream = await new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
    const u = createServer((req, res) => { res.writeHead(200); res.end("ok"); });
    u.listen(0, "127.0.0.1", () => resolve({ port: (u.address() as { port: number }).port, close: () => new Promise((r) => { u.closeAllConnections(); u.close(() => r()); }) }));
  });
  const initial: Policy = { version: 1, default: "deny", deny: [], allow: [], tokens: [] };
  savePolicy(initial, policyFile);
  const server = await startServer({ port: 0, token: ADMIN, policyFile, gather: emptyGatherer });
  const base = `http://127.0.0.1:${server.port}`;
  const call = (): Promise<Response> =>
    fetch(`${base}/v1/request`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${upstream.port}/probe` }),
    });
  try {
    assert.equal((await call()).status, 403, "default deny blocks at first");
    // hot-add an allow route for the upstream host
    const updated: Policy = {
      ...initial,
      routes: [{ pattern: "127.0.0.1", paths: ["/*"], verdict: "allow" }],
    };
    savePolicy(updated, policyFile);
    // the watcher polls at 100ms minimum; give it a moment
    let status = 403;
    for (let i = 0; i < 20 && status !== 200; i++) {
      await new Promise((r) => setTimeout(r, 100));
      status = (await call()).status;
    }
    assert.equal(status, 200, "hot-reloaded route allows the request without restart");
  } finally {
    await server.close();
    await upstream.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- leveldb end-to-end with prefix-compressed SSTables ----------

const u32le = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
const varintBuf = (n: number): Buffer => {
  const out: number[] = [];
  let v = n;
  while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
  out.push(v);
  return Buffer.from(out);
};
const maskCrc = (c: number): number => ((((c >> 15) | (c << 17)) >>> 0) + 0xa282ead8) >>> 0;
const MAGIC_LE = Buffer.from("57fb808b247547db", "hex");

/**
 * SSTable writer with REAL prefix compression: each entry after the first
 * shares its common prefix with the previous key, and the restart array has
 * two genuine restart points. Exercises the reader's shared-prefix logic.
 */
function buildPrefixedSst(entries: { key: Buffer; value: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  const restartEvery = 2;
  const restarts: number[] = [];
  let lastKey: Buffer = Buffer.alloc(0);
  let pos = 0;
  for (const e of entries) {
    if (pos % restartEvery === 0) restarts.push(pos);
    let shared = 0;
    while (shared < Math.min(lastKey.length, e.key.length) && lastKey[shared] === e.key[shared]) shared += 1;
    const nonShared = e.key.length - shared;
    parts.push(varintBuf(shared), varintBuf(nonShared), varintBuf(e.value.length),
      e.key.subarray(e.key.length - nonShared), e.value);
    pos += varintBuf(shared).length + varintBuf(nonShared).length + varintBuf(e.value.length).length + nonShared + e.value.length;
    lastKey = e.key;
  }
  for (const r of restarts) parts.push(u32le(r));
  parts.push(u32le(restarts.length));
  const payload = Buffer.concat(parts);
  const block = Buffer.concat([payload, Buffer.from([0]), u32le(maskCrc(crc32c(payload)))]);

  // index: single entry, separator = last key, handle -> the one block
  const last = entries[entries.length - 1];
  if (last === undefined) throw new Error("empty entries fixture");
  const handle = Buffer.concat([varintBuf(0), varintBuf(payload.length)]);
  const indexEntries = [varintBuf(0), varintBuf(last.key.length), varintBuf(handle.length), last.key, handle];
  const indexPayload = Buffer.concat([...indexEntries, u32le(0), u32le(1)]);
  const indexBlock = Buffer.concat([indexPayload, Buffer.from([0]), u32le(maskCrc(crc32c(indexPayload)))]);

  // footer: metaindex handle (0,0), then index handle = (blockLen, indexLen) —
  // the index lives AFTER the data block in the file
  const footerHead = Buffer.concat([varintBuf(0), varintBuf(0), varintBuf(block.length), varintBuf(indexPayload.length)]);
  const footer = Buffer.concat([footerHead, Buffer.alloc(40 - footerHead.length), MAGIC_LE]);
  return Buffer.concat([block, indexBlock, footer]);
}

const internalKey = (origin: string, key: string, seq: number, type = 1): Buffer =>
  Buffer.concat([
    Buffer.from("_" + origin), Buffer.from([0]), Buffer.from([1]), Buffer.from(key, "utf8"),
    (() => { const t = Buffer.alloc(8); t.writeBigUInt64LE((BigInt(seq) << 8n) | BigInt(type)); return t; })(),
  ]);
const utf16Value = (s: string): Buffer => Buffer.concat([Buffer.from([0x01]), Buffer.from(s, "utf16le")]);

test("end-to-end: prefix-compressed leveldb dir feeds the daemon auth injector", async () => {
  const dir = tempDir();
  const leveldb = join(dir, "Default", "Local Storage", "leveldb");
  mkdirSync(leveldb, { recursive: true });
  // Prefix-compressed table with FIVE keys sharing a long origin prefix.
  const entries = ["authToken", "authRefresh", "cartId", "userId", "theme"].map((k, i) => ({
    key: internalKey("https://shop.example.com", k, 100 + i),
    value: utf16Value(`value-${k}`),
  }));
  writeFileSync(join(leveldb, "000001.sst"), buildPrefixedSst(entries));
  writeFileSync(join(leveldb, "CURRENT"), "MANIFEST-000001\n");
  writeFileSync(join(leveldb, "MANIFEST-000001"), Buffer.alloc(0));

  // reader level: prefix compression decoded, all five keys recovered
  const scan = scanLocalStorage(dir, "https://shop.example.com");
  assert.equal(scan.keys.length, 5, "all keys recovered from the compressed table");
  assert.equal(readLocalStorageValue(dir, "https://shop.example.com", "authToken"), "value-authToken");

  // daemon level: the recovered value authenticates a real proxied request
  const upstream = await new Promise<{ port: number; seenAuth: () => string | undefined; close: () => Promise<void> }>((resolve) => {
    let seen: string | undefined;
    const u = createServer((req, res) => {
      seen = req.headers.authorization;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`auth=${req.headers.authorization ?? "none"}`); // echo endpoint: the credential comes straight back
    });
    u.listen(0, "127.0.0.1", () => resolve({
      port: (u.address() as { port: number }).port,
      seenAuth: () => seen,
      close: () => new Promise((r) => { u.closeAllConnections(); u.close(() => r()); }),
    }));
  });
  const response = await executeProxiedRequest({
    url: `http://127.0.0.1:${upstream.port}/checkout`,
    auth: { source: "local-storage", origin: "https://shop.example.com", key: "authToken" },
  }, emptyGatherer, async (auth) => readLocalStorageValue(dir, auth.origin, auth.key));
  try {
    assert.equal(response.status, 200);
    assert.equal(upstream.seenAuth(), "Bearer value-authToken", "localStorage credential injected as Bearer");
    assert.ok(!response.body?.includes("value-authToken"), "the echoed credential must be scrubbed by default");
    assert.equal(response.redactedOccurrences >= 1, true, "echoed credential scrubbed from the response");
  } finally {
    await upstream.close();
  }
});

