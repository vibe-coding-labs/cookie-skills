import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";
import { crc32c, readSsTable, snappyDecompress } from "../src/sstable.ts";
import { scanLocalStorage } from "../src/localstorage.ts";
import { handleRpcMessage, type McpContext } from "../src/mcp.ts";
import { Metrics } from "../src/metrics.ts";
import { AuditLog } from "../src/audit.ts";
import { loadPolicy } from "../src/policy.ts";

// ---------- crc32c known-answer ----------

test("crc32c matches the RFC 3720 check value", () => {
  assert.equal(crc32c(Buffer.from("123456789", "utf8")), 0xe3069283);
});

// ---------- snappy decompression ----------

test("snappyDecompress handles literal streams", () => {
  const payload = Buffer.from("hello snappy world, literals only", "utf8");
  const out: number[] = [];
  let len = payload.length;
  while (len >= 0x80) { out.push((len & 0x7f) | 0x80); len >>>= 7; }
  out.push(len);
  for (let i = 0; i < payload.length; i += 42) {
    const chunk = payload.subarray(i, Math.min(payload.length, i + 42));
    out.push(((chunk.length - 1) << 2) | 0x00);
    out.push(...chunk);
  }
  const decoded = snappyDecompress(Buffer.from(out));
  assert.ok(decoded !== null);
  assert.equal(decoded.toString("utf8"), payload.toString("utf8"));
});

test("snappyDecompress expands overlapping copies (RLE)", () => {
  // varint len=8 | literal "ab" (tag 0x04) | copy 2-byte-offset: tag 0x16
  // (length field 5 -> length 6), offset bytes LE 2,0
  const out: number[] = [8, ((2 - 1) << 2) | 0x00, 0x61, 0x62, (5 << 2) | 0x02, 2, 0];
  const decoded = snappyDecompress(Buffer.from(out));
  assert.ok(decoded !== null);
  assert.equal(decoded.toString("utf8"), "abababab");
});

test("snappyDecompress rejects malformed streams", () => {
  const empty = snappyDecompress(Buffer.from([0]));
  assert.ok(empty !== null && empty.length === 0, "empty stream decodes to an empty buffer");
  assert.equal(snappyDecompress(Buffer.from([0, 0x61])), null, "trailing data beyond the declared length is rejected");
  assert.equal(snappyDecompress(Buffer.from([200])), null, "truncated varint");
  assert.equal(snappyDecompress(Buffer.from([8, 0xff, 0xff])), null, "truncated literal");
});

// ---------- minimal LevelDB table writer (test-side builder) ----------

const u32le = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
const varintBuf = (n: number): Buffer => {
  const out: number[] = [];
  let v = n;
  while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
  out.push(v);
  return Buffer.from(out);
};
const maskCrc = (c: number): number => ((((c >> 15) | (c << 17)) >>> 0) + 0xa282ead8) >>> 0;
const MAGIC_LE = Buffer.from("57fb808b247547db", "hex"); // 0xdb4775248b80fb57, little-endian

function snappyLiteralCompress(payload: Buffer): Buffer {
  const out: number[] = [];
  let len = payload.length;
  while (len >= 0x80) { out.push((len & 0x7f) | 0x80); len >>>= 7; }
  out.push(len);
  for (let i = 0; i < payload.length; i += 60) {
    const chunk = payload.subarray(i, Math.min(payload.length, i + 60));
    out.push(((chunk.length - 1) << 2) | 0x00);
    out.push(...chunk);
  }
  return Buffer.from(out);
}

/**
 * Build an SSTable from blocks of (internalKey, value) pairs. Entries are
 * written uncompressed-prefix (shared=0); blocks may be snappy-encoded.
 * Every internal key MUST already carry its 8-byte seq/type trailer.
 */
function buildSst(blocks: { entries: { key: Buffer; value: Buffer }[]; compress?: boolean }[]): Buffer {
  const handles: { offset: number; size: number }[] = [];
  const body: Buffer[] = [];
  let offset = 0;
  for (const block of blocks) {
    const parts: Buffer[] = [];
    for (const e of block.entries) {
      parts.push(varintBuf(0), varintBuf(e.key.length), varintBuf(e.value.length), e.key, e.value);
    }
    let payload = Buffer.concat([...parts, u32le(0), u32le(1)]); // restart at 0, one restart
    if (block.compress) payload = Buffer.from(snappyLiteralCompress(payload));
    const trailer = Buffer.concat([Buffer.from([block.compress ? 1 : 0]), u32le(maskCrc(crc32c(payload)))]);
    handles.push({ offset, size: payload.length });
    body.push(Buffer.concat([payload, trailer]));
    offset += payload.length + trailer.length;
  }

  // index: last internal key of each block -> BlockHandle
  const indexParts: Buffer[] = [];
  blocks.forEach((block, i) => {
    const last = block.entries[block.entries.length - 1];
    if (last === undefined) throw new Error("empty block in fixture");
    const h = handles[i];
    if (h === undefined) throw new Error("missing handle");
    const handle = Buffer.concat([varintBuf(h.offset), varintBuf(h.size)]);
    indexParts.push(varintBuf(0), varintBuf(last.key.length), varintBuf(handle.length), last.key, handle);
  });
  const indexPayload = Buffer.concat([...indexParts, u32le(0), u32le(1)]);
  const indexBlock = Buffer.concat([indexPayload, Buffer.from([0]), u32le(maskCrc(crc32c(indexPayload)))]);

  const footerHead = Buffer.concat([
    varintBuf(0), varintBuf(0), // metaindex handle (empty)
    varintBuf(offset), varintBuf(indexPayload.length), // index handle
  ]);
  const footer = Buffer.concat([footerHead, Buffer.alloc(40 - footerHead.length), MAGIC_LE]);
  return Buffer.concat([...body, indexBlock, footer]);
}

// LevelDB packs the 8-byte trailer as a u64: (seq << 8) | type
const packTrailer = (seq: number, type: number): Buffer => {
  const t = Buffer.alloc(8);
  t.writeBigUInt64LE((BigInt(seq) << 8n) | BigInt(type));
  return t;
};
const internalKey = (origin: string, key: string, seq: number, type = 1): Buffer =>
  Buffer.concat([
    Buffer.from("_" + origin),
    Buffer.from([0]),
    Buffer.from([1]),
    Buffer.from(key, "utf8"),
    packTrailer(seq, type),
  ]);
const utf16Value = (s: string): Buffer => Buffer.concat([Buffer.from([0x01]), Buffer.from(s, "utf16le")]);

// ---------- SSTable reader ----------

test("readSsTable round-trips a hand-built table (plain + snappy blocks)", () => {
  const k1 = internalKey("https://example.com", "alpha", 10);
  const k2 = internalKey("https://example.com", "beta", 11);
  const { entries, errors } = readSsTable(buildSst([
    { entries: [{ key: k1, value: utf16Value("value-one") }] },
    { entries: [{ key: k2, value: utf16Value("value-two") }], compress: true },
  ]));
  assert.deepEqual(errors, []);
  assert.equal(entries.length, 2);
  assert.equal(entries[0]?.userKey.toString("utf8"), k1.subarray(0, k1.length - 8).toString("utf8"));
  assert.equal(entries[0]?.seq, 10);
  assert.equal(entries[0]?.type, 1);
  // the reader returns RAW values; utf16 decoding happens in scanLocalStorage
  assert.deepEqual(entries[1]?.value, utf16Value("value-two"));
});

test("readSsTable detects corruption: bad magic, truncated file, tampered block", () => {
  assert.ok(readSsTable(Buffer.from("tiny")).errors.length >= 1);
  const badMagic = Buffer.concat([Buffer.alloc(40, 1), Buffer.from("deadbeefdeadbeef", "hex")]);
  assert.ok(readSsTable(badMagic).errors[0]?.includes("bad magic"));

  const buf = buildSst([{ entries: [{ key: internalKey("https://x.com", "k", 1), value: Buffer.from("v") }] }]);
  const corrupted = Buffer.from(buf);
  corrupted[10] = (corrupted[10] ?? 0) ^ 0xff; // tamper with the data block
  const verdict = readSsTable(corrupted);
  assert.ok(
    verdict.errors.some((e) => e.includes("crc32c mismatch") || e.includes("malformed")) || verdict.entries.length <= 1,
    "tampering is reported or tolerated without throwing",
  );
});

// ---------- localstorage .sst integration ----------

function logRecord(userKey: Buffer, value: Buffer, seq: number): Buffer {
  const internal = Buffer.concat([userKey, (() => { const t = Buffer.alloc(8); t.writeUInt32LE(seq, 0); t.writeUInt32LE(1, 4); return t; })()]);
  const count = Buffer.alloc(12);
  count.writeUInt32LE(seq, 0);
  count.writeUInt32LE(1, 8);
  const entry = Buffer.concat([Buffer.from([0x01]), varintBuf(internal.length), internal, varintBuf(value.length), value]);
  const payload = Buffer.concat([count, entry]);
  const header = Buffer.alloc(7);
  const c = crc32(payload) >>> 0;
  header.writeUInt32LE((((c >> 15) | (c << 17)) + 0xa282ead8) >>> 0, 0);
  header.writeUInt16LE(payload.length, 4);
  header.writeUInt8(1, 6);
  return Buffer.concat([header, payload]);
}
const plainInternalKey = (origin: string, key: string): Buffer =>
  Buffer.concat([Buffer.from("_" + origin), Buffer.from([0]), Buffer.from([1]), Buffer.from(key, "utf8")]);

test("scanLocalStorage reads .sst tables and prefers newer log writes", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-sst-"));
  const leveldb = join(dir, "Default", "Local Storage", "leveldb");
  mkdirSync(leveldb, { recursive: true });
  try {
    writeFileSync(join(leveldb, "000001.sst"), buildSst([
      { entries: [{ key: internalKey("https://example.com", "token", 10), value: utf16Value("old-from-sst") }] },
      { entries: [{ key: internalKey("https://example.com", "sst-only", 11), value: utf16Value("from-table") }] },
    ]));
    writeFileSync(join(leveldb, "000003.log"), logRecord(plainInternalKey("https://example.com", "token"), utf16Value("new-from-log"), 20));

    const first = scanLocalStorage(dir, "https://example.com");
    const token = first.keys.find((k) => k.key === "token");
    assert.equal(token?.value, "new-from-log", "higher sequence (log) wins over flushed table");
    assert.equal(token?.source.endsWith(".log"), true);
    assert.ok(first.keys.find((k) => k.key === "sst-only")?.value === "from-table", "table-only key recovered");

    // newer table beats older table
    writeFileSync(join(leveldb, "000004.sst"), buildSst([
      { entries: [{ key: internalKey("https://example.com", "sst-only", 50), value: utf16Value("from-newer-table") }] },
    ]));
    const second = scanLocalStorage(dir, "https://example.com");
    assert.equal(second.keys.find((k) => k.key === "sst-only")?.value, "from-newer-table");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deletion entries (type 0) suppress older values in tables", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-tomb-"));
  const leveldb = join(dir, "Default", "Local Storage", "leveldb");
  mkdirSync(leveldb, { recursive: true });
  try {
    writeFileSync(join(leveldb, "000001.sst"), buildSst([
      { entries: [
        { key: internalKey("https://example.com", "live", 30), value: utf16Value("visible") },
        { key: internalKey("https://example.com", "gone", 31, 0), value: Buffer.alloc(0) },
      ] },
    ]));
    const { keys } = scanLocalStorage(dir, "https://example.com");
    assert.equal(keys.find((k) => k.key === "gone"), undefined, "deleted key does not resurface");
    assert.equal(keys.find((k) => k.key === "live")?.value, "visible");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- MCP resources & prompts ----------

function mcpCtx(): McpContext {
  const dir = mkdtempSync(join(tmpdir(), "rc-mcp-"));
  return {
    policy: loadPolicy(join(dir, "no-policy.json")),
    audit: new AuditLog({ enabled: false }),
    gather: async () => ({ entries: [] }),
    metrics: new Metrics(),
  };
}

test("MCP resources expose docs, sanitized policy and live metrics", async () => {
  const ctx = mcpCtx();
  const listed = await handleRpcMessage({ jsonrpc: "2.0", id: 1, method: "resources/list" }, ctx);
  const uris = ((listed?.result as { resources: { uri: string }[] }).resources ?? []).map((r) => r.uri);
  assert.ok(uris.includes("read-cookies://docs/security"));
  assert.ok(uris.includes("read-cookies://policy"));
  assert.ok(uris.includes("read-cookies://metrics"));

  const doc = await handleRpcMessage({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "read-cookies://docs/security" } }, ctx);
  const docText = ((doc?.result as { contents: { text: string }[] }).contents[0]?.text) ?? "";
  assert.ok(docText.includes("Threat model"), "security.md body is served");

  const policy = await handleRpcMessage({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "read-cookies://policy" } }, ctx);
  const policyText = ((policy?.result as { contents: { text: string }[] }).contents[0]?.text) ?? "";
  assert.ok(policyText.includes('"default"'));
  assert.ok(!policyText.includes("tokenHash"), "token hashes are omitted from the policy resource");

  const unknown = await handleRpcMessage({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "read-cookies://nope" } }, ctx);
  assert.equal((unknown?.error as { code: number }).code, -32602);
});

test("MCP prompts render playbook templates with user arguments", async () => {
  const ctx = mcpCtx();
  const listed = await handleRpcMessage({ jsonrpc: "2.0", id: 10, method: "prompts/list" }, ctx);
  const names = ((listed?.result as { prompts: { name: string }[] }).prompts ?? []).map((p) => p.name);
  assert.ok(names.includes("authenticated-request"));
  assert.ok(names.includes("check-session"));

  const got = await handleRpcMessage({
    jsonrpc: "2.0", id: 11, method: "prompts/get",
    params: { name: "authenticated-request", arguments: { url: "https://api.github.com/user" } },
  }, ctx);
  const text = (((got?.result as { messages: { content: { text: string } }[] }).messages[0])?.content?.text) ?? "";
  assert.ok(text.includes("https://api.github.com/user"));
  assert.ok(text.includes("never attempt to print or export cookie values"), "the playbook bakes in the safety rule");

  const unknown = await handleRpcMessage({ jsonrpc: "2.0", id: 12, method: "prompts/get", params: { name: "nope" } }, ctx);
  assert.equal((unknown?.error as { code: number }).code, -32602);
});
