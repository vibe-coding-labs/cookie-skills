/**
 * Read-only LevelDB Sorted-String-Table (.sst) parser — the missing half of
 * localStorage recovery. Chromium compacts older writes from the `.log` into
 * `.sst` files; without this reader, any session whose writes were already
 * flushed looked empty.
 *
 * Implemented from the LevelDB table format spec (read-only):
 *   footer (last 48 bytes): metaindex BlockHandle + index BlockHandle
 *                           (varint-prefixed) + padding + 8-byte magic
 *   index block:            separator key -> BlockHandle (offset,size)
 *   data block:             entries (shared/non_shared/value_len varints +
 *                           key delta + value), restart array, then
 *                           1-byte compression type + 4-byte crc32c
 *   compression:            0 = none, 1 = Snappy (raw stream, decompressed
 *                           here without any dependency)
 *   internal keys:          userKey + 8-byte trailer (u64le: seq<<8 | type),
 *                           type 1 = value, 0 = deletion
 *
 * Robustness goals: a corrupt block or page yields an error string, never a
 * throw from the top-level entry point; healthy blocks still produce entries.
 */
const TABLE_MAGIC = 0xdb4775248b80fb57n;
const FOOTER_LEN = 48;
const BLOCK_TRAILER_LEN = 5; // 1 byte compression type + 4 byte crc32c
const MAX_BLOCK_LEN = 8 << 20; // sanity bound: no legitimate block is 8 MiB
const TYPE_DELETION = 0;
const TYPE_VALUE = 1;
const COMP_NONE = 0;
const COMP_SNAPPY = 1;

export interface SsTableEntry {
  /** user key WITHOUT the 8-byte (seq|type) trailer */
  userKey: Buffer;
  value: Buffer;
  seq: number;
  /** 1 = value (live), 0 = deletion */
  type: number;
}

export interface SsTableResult {
  entries: SsTableEntry[];
  errors: string[];
}

// ---------- varints ----------

function readVarint(buf: Buffer, offset: number): { value: number; next: number } | null {
  let result = 0;
  let shift = 0;
  let pos = offset;
  for (let i = 0; i < 10; i++) {
    if (pos >= buf.length) return null;
    const b = buf[pos];
    if (b === undefined) return null;
    pos += 1;
    result += (b & 0x7f) * Math.pow(2, shift);
    if ((b & 0x80) === 0) return { value: result, next: pos };
    shift += 7;
  }
  return null; // malformed: more than 10 bytes
}

// ---------- crc32c (Castagnoli), with LevelDB masking ----------

const CRC32C_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32c(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    const byte = buf[i] ?? 0;
    crc = (CRC32C_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** LevelDB stores the checksum masked so it cannot contain a 0x00 byte. */
function maskCrc(crc: number): number {
  return ((((crc >> 15) | (crc << 17)) >>> 0) + 0xa282ead8) >>> 0;
}

// ---------- Snappy raw-format decompression ----------

function readVarint32(buf: Buffer, offset: number): { value: number; next: number } | null {
  return readVarint(buf, offset);
}

/**
 * Decompress a Snappy raw stream (the format LevelDB uses for block
 * compression). Supports literals and all three copy lengths, including
 * overlapping copies (offset < length), which Snappy relies on for runs.
 */
export function snappyDecompress(src: Buffer): Buffer | null {
  try {
    const lenHeader = readVarint32(src, 0);
    if (lenHeader === null) return null;
    const uncompressedLen = lenHeader.value;
    if (uncompressedLen > MAX_BLOCK_LEN) return null;
    const out = Buffer.alloc(uncompressedLen);
    let outPos = 0;
    let pos = lenHeader.next;
    while (pos < src.length) {
      const tag = src[pos];
      if (tag === undefined) return null;
      pos += 1;
      const kind = tag & 0x03;
      if (kind === 0) {
        // literal
        const lenField = tag >> 2;
        let length: number;
        if (lenField < 60) {
          length = lenField + 1;
        } else {
          const extra = lenField - 59; // 1..4 bytes
          if (pos + extra > src.length) return null;
          length = 0;
          for (let i = 0; i < extra; i++) {
            length += (src[pos + i] ?? 0) * Math.pow(256, i);
          }
          pos += extra;
          length += 1;
        }
        if (pos + length > src.length || outPos + length > uncompressedLen) return null;
        src.copy(out, outPos, pos, pos + length);
        pos += length;
        outPos += length;
      } else {
        // copy — offset size depends on the tag's top bits
        let length: number;
        let offset: number;
        if (kind === 1) {
          length = 4 + ((tag >> 2) & 0x07);
          if (pos >= src.length) return null;
          offset = ((tag >> 5) << 8) | (src[pos] ?? 0);
          pos += 1;
        } else if (kind === 2) {
          length = (tag >> 2) + 1;
          if (pos + 2 > src.length) return null;
          offset = (src[pos] ?? 0) + (src[pos + 1] ?? 0) * 256;
          pos += 2;
        } else {
          length = (tag >> 2) + 1;
          if (pos + 4 > src.length) return null;
          offset = src.readUInt32LE(pos);
          pos += 4;
        }
        if (offset === 0 || offset > outPos || outPos + length > uncompressedLen) return null;
        // overlapping copies must be expanded byte-by-byte (RLE pattern)
        for (let i = 0; i < length; i++) {
          out[outPos] = out[outPos - offset] ?? 0;
          outPos += 1;
        }
      }
    }
    if (outPos !== uncompressedLen) return null;
    return out;
  } catch {
    return null;
  }
}

// ---------- block decoding ----------

interface BlockHandle {
  offset: number;
  size: number;
}

function readHandle(buf: Buffer, offset: number): { handle: BlockHandle; next: number } | null {
  const off = readVarint(buf, offset);
  if (off === null) return null;
  const size = readVarint(buf, off.next);
  if (size === null) return null;
  return { handle: { offset: off.value, size: size.value }, next: size.next };
}

/** Extract the raw data payload of a block: decompress + verify checksum. */
function blockPayload(buf: Buffer, handle: BlockHandle, errors: string[], label: string): Buffer | null {
  if (handle.offset + handle.size + BLOCK_TRAILER_LEN > buf.length) {
    errors.push(`${label}: block extends past end of file`);
    return null;
  }
  const raw = buf.subarray(handle.offset, handle.offset + handle.size);
  const typeByte = buf[handle.offset + handle.size];
  const storedCrc = buf.readUInt32LE(handle.offset + handle.size + 1);
  if (storedCrc !== maskCrc(crc32c(raw))) {
    errors.push(`${label}: crc32c mismatch — block corrupted`);
    return null;
  }
  if (typeByte === COMP_NONE) return Buffer.from(raw);
  if (typeByte === COMP_SNAPPY) {
    const out = snappyDecompress(raw);
    if (out === null) {
      errors.push(`${label}: snappy decompression failed`);
      return null;
    }
    return out;
  }
  errors.push(`${label}: unknown compression type ${typeByte}`);
  return null;
}

/**
 * Decode entries from a data-block payload: everything before the restart
 * array. Returns (shared, non_shared, valueLen) triples decoded into full
 * keys/values with prefix compression applied.
 */
function decodeBlockEntries(payload: Buffer): { key: Buffer; value: Buffer }[] {
  // Block layout: [entries][restart offsets * n][n (u32)][type][crc].
  // The LAST u32 is the restart COUNT — the data region ends before the
  // restart array, i.e. at payload.length - 4 - 4*n.
  const numRestarts = payload.readUInt32LE(payload.length - 4);
  const dataLen = Math.max(0, payload.length - 4 - numRestarts * 4);
  const out: { key: Buffer; value: Buffer }[] = [];
  let pos = 0;
  let lastKey = Buffer.alloc(0);
  while (pos < dataLen) {
    const shared = readVarint(payload, pos);
    if (shared === null) break;
    const nonShared = readVarint(payload, shared.next);
    if (nonShared === null) break;
    const valueLen = readVarint(payload, nonShared.next);
    if (valueLen === null) break;
    pos = valueLen.next;
    if (pos + nonShared.value + valueLen.value > dataLen) break;
    const key = Buffer.concat([
      lastKey.subarray(0, Math.min(shared.value, lastKey.length)),
      payload.subarray(pos, pos + nonShared.value),
    ]);
    pos += nonShared.value;
    const value = Buffer.from(payload.subarray(pos, pos + valueLen.value));
    pos += valueLen.value;
    out.push({ key, value });
    lastKey = key;
  }
  if (process.env.SST_TRACE === "1") {
    process.stderr.write(`TRACE decodeBlockEntries: ${out.length} entries, dataLen=${dataLen}, payload=${payload.length}\n`);
    for (const e of out) process.stderr.write(`  key=${JSON.stringify(e.key.toString("utf8"))} vlen=${e.value.length}\n`);
  }
  return out;
}

/** Split an internal key into userKey + (seq, type). */
function splitInternalKey(key: Buffer): SsTableEntry | null {
  if (key.length < 8) return null;
  const trailer = key.readBigUInt64LE(key.length - 8);
  const seq = Number(trailer >> 8n);
  const type = Number(trailer & 0xffn);
  return { userKey: key.subarray(0, key.length - 8), value: Buffer.alloc(0), seq, type };
}

/** Top-level read: every live + deleted entry with seq/type, best effort. */
export function readSsTable(buf: Buffer): SsTableResult {
  const errors: string[] = [];
  const entries: SsTableEntry[] = [];
  if (buf.length < FOOTER_LEN) {
    errors.push("file smaller than the 48-byte footer");
    return { entries, errors };
  }
  const footer = buf.subarray(buf.length - FOOTER_LEN);
  if (footer.readBigUInt64LE(FOOTER_LEN - 8) !== TABLE_MAGIC) {
    errors.push('bad magic (expected LevelDB table magic 0xdb4775248b80fb57)');
    return { entries, errors };
  }
  // footer layout: metaindex BlockHandle FIRST, then the index BlockHandle —
  // skipping the metaindex is what makes the index readable at all.
  const metaindex = readHandle(footer, 0);
  if (metaindex === null) {
    errors.push("malformed footer: cannot read metaindex BlockHandle");
    return { entries, errors };
  }
  const indexHandle = readHandle(footer, metaindex.next);
  if (indexHandle === null) {
    errors.push("malformed footer: cannot read index BlockHandle");
    return { entries, errors };
  }
  const indexPayload = blockPayload(buf, indexHandle.handle, errors, "index");
  if (indexPayload === null) return { entries, errors };

  for (const { key, value } of decodeBlockEntries(indexPayload)) {
    void key; // separators are informational in a full scan
    const dataHandle = readHandle(value, 0);
    if (dataHandle === null) {
      errors.push("index entry: malformed BlockHandle");
      continue;
    }
    const payload = blockPayload(buf, dataHandle.handle, errors, "data");
    if (payload === null) continue;
    for (const { key: internalKey, value: val } of decodeBlockEntries(payload)) {
      const split = splitInternalKey(internalKey);
      if (split === null) {
        errors.push("data entry: internal key shorter than the 8-byte trailer");
        continue;
      }
      entries.push({ ...split, value: val });
    }
  }
  if (process.env.SST_TRACE === "1") process.stderr.write(`TRACE readSsTable: ${entries.length} entries, errors=${JSON.stringify(errors)}\n`);
  return { entries, errors };
}
