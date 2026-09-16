import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeBinaryCookies, type BinaryCookie } from "../src/binarycookies.ts";

/** Build a binarycookies file from cookie descriptors, mirroring Safari's writer layout. */
function buildFile(cookies: { domain: string; name: string; path: string; value: string; flags: number; expires: number; creation: number; comment?: string }[]): Buffer {
  const chunks: Buffer[] = [];
  const pageParts: Buffer[] = [];
  const u32le = (n: number): Buffer => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n >>> 0, 0);
    return b;
  };
  const f64le = (n: number): Buffer => {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(n, 0);
    return b;
  };
  const cstr = (s: string): Buffer => Buffer.concat([Buffer.from(s, "utf8"), Buffer.from([0x00])]);

  const pageCookies: Buffer[] = cookies.map((c) => {
    const comment = c.comment !== undefined ? cstr(c.comment) : null;
    const domain = cstr(c.domain);
    const name = cstr(c.name);
    const path = cstr(c.path);
    const value = cstr(c.value);
    const headerSize = 4 * 10 + 8 + 8; // 10 u32s + expires f64 + creation f64
    const commentOffset = comment !== null ? headerSize : 0;
    const domainOffset = commentOffset + (comment !== null ? comment.length : 0);
    const nameOffset = domainOffset + domain.length;
    const pathOffset = nameOffset + name.length;
    const valueOffset = pathOffset + path.length;
    const size = valueOffset + value.length;
    const rec = Buffer.concat([
      u32le(size),
      u32le(0), // unknown
      u32le(c.flags),
      u32le(0), // unknown
      u32le(domainOffset),
      u32le(nameOffset),
      u32le(pathOffset),
      u32le(valueOffset),
      u32le(commentOffset),
      u32le(0), // end header
      f64le(c.expires),
      f64le(c.creation),
      ...(comment !== null ? [comment] : []),
      domain,
      name,
      path,
      value,
    ]);
    // Physical record = 10 u32s + 2 f64s + the string area (the stored `size`
    // only bounds the value string; deltas between offsets are the lengths).
    const stringBytes = (comment?.length ?? 0) + domain.length + name.length + path.length + value.length;
    assert.equal(rec.length, headerSize + stringBytes);
    return rec;
  });

  // Page: tag + count + offsets + end marker + cookie records
  pageParts.push(Buffer.from([0x00, 0x00, 0x01, 0x00]));
  pageParts.push(u32le(cookies.length));
  let offset = 4 + 4 + cookies.length * 4 + 4; // tag + count + offsets + end marker
  for (const rec of pageCookies) {
    pageParts.push(u32le(offset));
    offset += rec.length;
  }
  pageParts.push(u32le(0));
  pageParts.push(...pageCookies);
  const page = Buffer.concat(pageParts);

  // File header: magic + page count + page size
  chunks.push(Buffer.from("cook", "utf8"));
  chunks.push(u32be(1));
  chunks.push(u32be(page.length));
  chunks.push(page);
  chunks.push(Buffer.alloc(8)); // checksum
  const file = Buffer.concat(chunks);
  return file;

  function u32be(n: number): Buffer {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0, 0);
    return b;
  }
}

test("decodes a handcrafted binarycookies file", () => {
  const file = buildFile([
    { domain: ".github.com", name: "logged_in", path: "/", value: "yes", flags: 0x0005, expires: 1000.5, creation: 10 },
    { domain: "example.com", name: "sid", path: "/app", value: "abc123", flags: 0x0000, expires: 0, creation: 1 },
  ]);
  const cookies = decodeBinaryCookies(file);
  assert.equal(cookies.length, 2);
  const [first, second] = cookies as [BinaryCookie, BinaryCookie];
  assert.equal(first.domain, ".github.com");
  assert.equal(first.name, "logged_in");
  assert.equal(first.path, "/");
  assert.equal(first.value, "yes");
  assert.equal(first.secure, true);
  assert.equal(first.httpOnly, true);
  assert.equal(first.expires, 1000.5 + 978307200);
  assert.equal(first.creation, 10 + 978307200);
  assert.equal(second.value, "abc123");
  assert.equal(second.secure, false);
  assert.equal(second.expires, null);
});

test("truncates value at embedded NUL and decodes sameSite bits", () => {
  const file = buildFile([
    { domain: ".example.com", name: "k", path: "/", value: "v", flags: 0x0202, expires: 5, creation: 5 },
  ]);
  const [cookie] = decodeBinaryCookies(file) as [BinaryCookie];
  assert.equal(cookie.sameSite, "strict"); // (0x0202 >> 8) & 3 == 2
  assert.equal(cookie.secure, false);
  assert.equal(cookie.value, "v");
});

test("rejects files with a bad magic", () => {
  const file = Buffer.concat([Buffer.from("nope"), Buffer.alloc(32)]);
  assert.throws(() => decodeBinaryCookies(file), /signature/);
});

test("rejects absurd page counts without allocating", () => {
  const header = Buffer.concat([Buffer.from("cook"), (() => { const b = Buffer.alloc(4); b.writeUInt32BE(0x7fffffff, 0); return b; })()]);
  assert.throws(() => decodeBinaryCookies(header), /page count/);
});

/**
 * Golden fixture in the exact on-disk layout Safari writes (synthesized with
 * placeholder values so no real cookies are committed).
 */
test("parses a real-world-shaped fixture file", () => {
  const fixturePath = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "cookies.binarycookies");
  const cookies = decodeBinaryCookies(readFileSync(fixturePath));
  assert.equal(cookies.length, 3);
  const byName = new Map(cookies.map((c) => [c.name, c]));
  const session = byName.get("sessionid");
  assert.ok(session, "sessionid cookie present");
  assert.equal(session.domain, ".example.com");
  assert.equal(session.value, "PLACEHOLDER_VALUE");
  assert.equal(session.secure, true);
  assert.equal(session.httpOnly, true);
  assert.ok((session.expires ?? 0) > 1_700_000_000, "expiry converted to unix seconds");
});
