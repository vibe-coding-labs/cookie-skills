/**
 * Read-only Chromium Local Storage scanner.
 *
 * Chromium stores localStorage in a LevelDB under
 *   <profile>/Local Storage/leveldb/
 * The live writes sit in the `.log` file as LevelDB log records (32 KiB
 * blocks; 7-byte record header: 4-byte masked crc32, 2-byte length, 1-byte
 * type). Each record carries a LevelDB internal key:
 *   <user-key> <8-byte seq<<8|type>
 * where user-key is `_<origin>\\x00\\x01<storage-key>` and values are either
 *   0x01 + UTF-16LE   (string values)
 *   0x00 + ASCII      (primitive values: numbers, booleans)
 *
 * Compacted data lives in `.ldb` SSTables which may be snappy-compressed —
 * this scanner reads the log files only and REPORTS the limitation (results
 * say which source each key came from). It is read-only and never writes.
 *
 * Values are credentials: callers (CLI/MCP) must only expose key NAMES;
 * values are reserved for daemon-side injection.
 */
import { createHash } from "node:crypto";
import { readSsTable } from "./sstable.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";

export interface LocalStorageKey {
  origin: string;
  key: string;
  /** utf8 string value (decoded from UTF-16LE / primitive as appropriate) */
  value: string;
  source: string;
}

interface LogRecord { data: Buffer }

function maskCrc(crc: number): number {
  return (((crc >> 15) | (crc << 17)) + 0xa282ead8) >>> 0;
}

/** Parse a LevelDB log file into data records (full + reassembled fragments). */
export function parseLogRecords(buf: Buffer): { records: LogRecord[]; corruptBlocks: number } {
  const records: LogRecord[] = [];
  let corruptBlocks = 0;
  let offset = 0;
  let pending: Buffer | null = null;
  while (offset + 7 <= buf.length) {
    const storedCrc = buf.readUInt32LE(offset);
    const length = buf.readUInt16LE(offset + 4);
    const type = buf[offset + 6];
    if (storedCrc === 0 && length === 0 && type === 0) {
      // zero padding — skip to next 32 KiB block boundary
      offset = (Math.floor(offset / 32768) + 1) * 32768;
      continue;
    }
    if (length > 32768 - 7 || offset + 7 + length > buf.length) {
      // A record length that overflows its 32 KiB block (or the file itself —
      // a torn final write) is unrecoverable framing damage: stop scanning,
      // count it, and keep whatever healthy records came before.
      corruptBlocks += 1;
      pending = null;
      break;
    }
    const payload = buf.subarray(offset + 7, offset + 7 + length);
    offset += 7 + length;
    const actual = maskCrc(crc32(payload) >>> 0);
    if (actual !== storedCrc) {
      corruptBlocks += 1;
      pending = null;
      continue;
    }
    switch (type) {
      case 1: // FULL
        records.push({ data: Buffer.from(payload) });
        pending = null;
        break;
      case 2: // FIRST
        pending = Buffer.from(payload);
        break;
      case 3: // MIDDLE
        pending = pending === null ? null : Buffer.concat([pending, payload]);
        break;
      case 4: // LAST
        if (pending !== null) {
          records.push({ data: Buffer.concat([pending, payload]) });
          pending = null;
        }
        break;
      default:
        corruptBlocks += 1;
    }
  }
  return { records, corruptBlocks };
}

/**
 * Chromium log payloads are WriteBatches:
 *   [12B header: 8B sequence + 4B count]
 *   then `count` entries of: type(1B, 0x01=put) + varint klen + internal-key
 *   + varint vlen + value
 * The internal key is user-key + 8B trailer (seq<<8|type, little-endian);
 * user-key itself is "_<origin>\x00\x01<storage-key>".
 */
function readVarint(buf: Buffer, offset: number): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let pos = offset;
  for (;;) {
    if (pos >= buf.length) throw new Error("varint runs past end");
    const b = buf[pos] as number;
    value += (b & 0x7f) * Math.pow(2, shift);
    pos += 1;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return { value, next: pos };
}

interface BatchPair { userKey: Buffer; value: Buffer; seq: number }

function parseWriteBatch(payload: Buffer): BatchPair[] {
  if (payload.length < 12) return [];
  const baseSeq = payload.readUInt32LE(0) + payload.readUInt32LE(4) * 0x100000000;
  const count = payload.readUInt32LE(8);
  const pairs: BatchPair[] = [];
  let pos = 12;
  for (let i = 0; i < count && pos < payload.length; i++) {
    const type = payload[pos] as number;
    pos += 1;
    if (type !== 0x01) break; // kTypeValue only
    const klenRes = readVarint(payload, pos);
    const klen = klenRes.value;
    pos = klenRes.next;
    if (klen < 8 + 1 || pos + klen > payload.length) break;
    const internal = payload.subarray(pos, pos + klen);
    pos += klen;
    const vlenRes = readVarint(payload, pos);
    const vlen = vlenRes.value;
    pos = vlenRes.next;
    if (pos + vlen > payload.length) break;
    const value = payload.subarray(pos, pos + vlen);
    pos += vlen;
    const userKey = internal.subarray(0, klen - 8);
    const trailer = internal.subarray(klen - 8);
    const seq = baseSeq + i;
    void trailer;
    pairs.push({ userKey, value, seq });
  }
  return pairs;
}

function decodeLocalStoragePair(userKey: Buffer): { origin: string; key: string } | null {
  const nul = userKey.indexOf(0x00);
  if (nul <= 0) return null;
  const origin = userKey.subarray(0, nul).toString("utf8");
  const keyBytes = userKey.subarray(nul + 1);
  if (keyBytes.length < 2 || keyBytes[0] !== 0x01) return null;
  return { origin: origin.replace(/^_/, ""), key: keyBytes.subarray(1).toString("utf8") };
}

function decodeValue(value: Buffer): string {
  if (value.length === 0) return "";
  if (value[0] === 0x00) return value.subarray(1).toString("utf8");
  if (value[0] === 0x01) {
    // UTF-16LE string (Chromium stores DOM strings this way); copy before
    // swapping bytes — subarray shares the caller's buffer. A trailing pad
    // byte may make the payload odd; drop it before decoding.
    let raw = Buffer.from(value.subarray(1));
    if (raw.length % 2 === 1) raw = raw.subarray(0, raw.length - 1);
    return raw.toString("utf16le");
  }
  return value.toString("latin1");
}

/** Chromium origins look like "https://example.com" or "example.com_8080"; extract the host. */
function originHostname(origin: string): string {
  const raw = origin.replace(/^_/, "");
  try {
    return new URL(raw.includes("://") ? raw : `http://${raw}`).hostname;
  } catch {
    return raw.split("/")[0] ?? "";
  }
}

export function localStorageDirs(userDataDir: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const check = (dir: string): void => {
    if (existsSync(dir) && !seen.has(dir)) { seen.add(dir); out.push(dir); }
  };
  check(join(userDataDir, "Default", "Local Storage", "leveldb"));
  let entries: string[] = [];
  try {
    entries = readdirSync(userDataDir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    check(join(userDataDir, entry, "Local Storage", "leveldb"));
  }
  return out;
}

/**
 * Scan localStorage entries whose key matches, for one origin.
 * Returns key names + values. The origin comparison is scheme-insensitive
 * ("https://example.com" and "chrome-extension://..." style origins both work;
 * we match on the host[:port] suffix recorded by Chromium, e.g. "example.com"
 * or "example.com_8080" for non-default ports).
 */
export function scanLocalStorage(userDataDir: string, origin: string): { keys: LocalStorageKey[]; corruptBlocks: number; filesScanned: number } {
  const target = new URL(origin);
  const hostPort = target.port !== "" && target.port !== "80" && target.port !== "443"
    ? `${target.hostname}_${target.port}`
    : target.hostname;
  const keys: LocalStorageKey[] = [];
  let corruptBlocks = 0;
  let filesScanned = 0;

  // Newest write wins ACROSS files: Chromium flushes older writes from the
  // .log into .sst tables, so a key may live in both. LevelDB sequence
  // numbers are the authority; tombstones (deletions) suppress older values.
  const bySeq = new Map<string, { seq: number; entry: LocalStorageKey | null }>();

  for (const dir of localStorageDirs(userDataDir)) {
    let files: string[] = [];
    try {
      const all = readdirSync(dir);
      files = all.filter((f) => f.endsWith(".log")).concat(all.filter((f) => f.endsWith(".sst")));
    } catch {
      continue;
    }
    for (const file of files) {
      let buf: Buffer;
      try {
        buf = readFileSync(join(dir, file));
      } catch {
        continue;
      }
      filesScanned += 1;
      const isSsTable = file.endsWith(".sst");
      if (!isSsTable) {
        // Only .log files use the write-batch record framing; feeding an .sst
        // to the log parser would count every table as corrupt blocks.
        const { records, corruptBlocks: cb } = parseLogRecords(buf);
        corruptBlocks += cb;
        for (const record of records) {
        for (const { userKey, value, seq } of parseWriteBatch(record.data)) {
          const pair = decodeLocalStoragePair(userKey);
          if (pair === null) continue;
          const originHost = originHostname(pair.origin);
          if (originHost !== hostPort) continue;
          const entry: LocalStorageKey = {
            origin: pair.origin,
            key: pair.key,
            value: decodeValue(value),
            source: file,
          };
          const prev = bySeq.get(pair.key);
          if (prev === undefined || seq >= prev.seq) {
            bySeq.set(pair.key, { seq, entry });
          }
        }
        }
      }
      if (isSsTable) {
        // Flushed table: same internal-key format as the log's write batch,
        // minus the record framing. Deletions become tombstones so an older
        // copy of the key in another table cannot resurface.
        const { entries, errors } = readSsTable(buf);
        for (const e of entries) {
          const pair = decodeLocalStoragePair(e.userKey);
          if (pair === null) continue;
          const originHost = originHostname(pair.origin);
          if (originHost !== hostPort) continue;
          const prev = bySeq.get(pair.key);
          if (prev !== undefined && e.seq < prev.seq) continue;
          if (e.type === 0) {
            bySeq.set(pair.key, { seq: e.seq, entry: null });
            continue;
          }
          bySeq.set(pair.key, {
            seq: e.seq,
            entry: {
              origin: pair.origin,
              key: pair.key,
              value: decodeValue(e.value),
              source: file,
            },
          });
        }
        if (errors.length > 0) corruptBlocks += errors.length;
      }
    }
  }
  for (const { entry } of bySeq.values()) {
    if (entry !== null) keys.push(entry);
  }
  return { keys, corruptBlocks, filesScanned };
}

/** Return only the localStorage VALUE for (origin, key); null when absent. */
export function readLocalStorageValue(userDataDir: string, origin: string, key: string): string | null {
  const found = scanLocalStorage(userDataDir, origin).keys.find((k) => k.key === key);
  return found === undefined ? null : found.value;
}

/** Stable fingerprint for audit correlation — never the value itself. */
export function keyFingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}
