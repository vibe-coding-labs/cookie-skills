/**
 * Parser for Safari's Cookies.binarycookies format, ported from the decoder
 * HackBrowserData depends on (github.com/moonD4rk/binarycookies, itself based
 * on cixtor's). Layout:
 *   header:  magic "cook" + page count + page sizes (big-endian)
 *   page:    tag 00 00 01 00 + cookie count + cookie offsets + 0x00000000
 *   cookie:  10 x u32 (size, ?, flags, ?, domain/name/path/value/comment
 *            offsets, end marker) + expires f64 + creation f64 (little-endian,
 *            seconds since Apple epoch 2001-01-01) + NUL-terminated strings.
 * Strings sit contiguously after the header in comment/domain/name/path/value
 * order; the stored "offsets" double as the string lengths between fields.
 */
import { appleSecondsToIso } from "./time.ts";

const MAGIC = 0x636f6f6b; // "cook"
const MAX_PAGES = 1 << 16;
const MAX_COOKIES_PER_PAGE = 1 << 20;
const MAX_COOKIE_SIZE = 4096;
/** Apple epoch (2001-01-01) in Unix seconds. */
const TIME_PADDING = 978307200;

export interface BinaryCookie {
  domain: string;
  name: string;
  path: string;
  value: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: "none" | "lax" | "strict" | "unspecified";
  /** Unix seconds, null when missing/invalid */
  expires: number | null;
  creation: number | null;
}

class Reader {
  offset = 0;
  buf: Buffer;

  constructor(buf: Buffer) {
    this.buf = buf;
  }

  take(n: number): Buffer {
    if (this.offset + n > this.buf.length) {
      throw new Error(`binarycookies: unexpected end of file at offset ${this.offset} (need ${n} bytes)`);
    }
    const slice = this.buf.subarray(this.offset, this.offset + n);
    this.offset += n;
    return slice;
  }

  u32be(): number {
    return this.take(4).readUInt32BE(0);
  }

  u32le(): number {
    return this.take(4).readUInt32LE(0);
  }

  f64le(): number {
    return this.take(8).readDoubleLE(0);
  }

  get remaining(): number {
    return this.buf.length - this.offset;
  }
}

function trimTerminator(data: Buffer): string {
  let end = data.length;
  if (end > 0 && data[end - 1] === 0x00) end -= 1;
  // Strings may run into trailing metadata; stop at the first embedded NUL.
  const nul = data.subarray(0, end).indexOf(0x00);
  return data.subarray(0, nul >= 0 ? nul : end).toString("utf8");
}

function appleToUnix(f: number): number | null {
  if (!Number.isFinite(f) || f <= 0) return null;
  return f + TIME_PADDING;
}

function sameSiteFromFlags(flags: number): BinaryCookie["sameSite"] {
  // Newer Safari builds park SameSite in bits 8-9: 1=lax, 2=strict, 3=none.
  switch ((flags >> 8) & 0b11) {
    case 1:
      return "lax";
    case 2:
      return "strict";
    case 3:
      return "none";
    default:
      return "unspecified";
  }
}

export function decodeBinaryCookies(buf: Buffer): BinaryCookie[] {
  const r = new Reader(buf);
  if (r.u32be() !== MAGIC) {
    throw new Error("binarycookies: invalid signature (expected \"cook\")");
  }
  const pageCount = r.u32be();
  if (pageCount > MAX_PAGES) {
    throw new Error(`binarycookies: page count too large: ${pageCount}`);
  }
  const pageSizes: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageSizes.push(r.u32be());
  }

  const cookies: BinaryCookie[] = [];
  for (const size of pageSizes) {
    const pageBuf = r.take(size);
    readPage(pageBuf, cookies);
  }
  return cookies;
}

export interface PartialDecode {
  cookies: BinaryCookie[];
  /** per-page parse failures; each page is independent, so one bad page never poisons the rest */
  errors: string[];
}

/**
 * Tolerant variant: parses as many pages as possible. A truncated or corrupt
 * page is reported in `errors` while cookies from the healthy pages still come
 * back — a half-readable Safari file beats no data at all. The header itself
 * must still be valid (otherwise nothing is knowable about the layout).
 */
export function decodeBinaryCookiesPartial(buf: Buffer): PartialDecode {
  const r = new Reader(buf);
  if (r.u32be() !== MAGIC) {
    throw new Error('binarycookies: invalid signature (expected "cook")');
  }
  const pageCount = r.u32be();
  if (pageCount > MAX_PAGES) {
    throw new Error(`binarycookies: page count too large: ${pageCount}`);
  }
  const pageSizes: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageSizes.push(r.u32be());
  }
  const cookies: BinaryCookie[] = [];
  const errors: string[] = [];
  for (let i = 0; i < pageSizes.length; i++) {
    const size = pageSizes[i];
    if (size === undefined) continue;
    try {
      readPage(r.take(size), cookies);
    } catch (err) {
      errors.push(`page ${i + 1}/${pageSizes.length}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { cookies, errors };
}

function readPage(pageBuf: Buffer, out: BinaryCookie[]): void {
  const p = new Reader(pageBuf);
  const tag = p.take(4);
  if (tag[0] !== 0x00 || tag[1] !== 0x00 || tag[2] !== 0x01 || tag[3] !== 0x00) {
    throw new Error("binarycookies: invalid page tag");
  }
  const count = p.u32le();
  if (count > MAX_COOKIES_PER_PAGE) {
    throw new Error(`binarycookies: cookie count too large: ${count}`);
  }
  const offsets: number[] = [];
  for (let i = 0; i < count; i++) {
    offsets.push(p.u32le());
  }
  if (p.u32le() !== 0x00000000) {
    throw new Error("binarycookies: invalid page end marker");
  }
  void offsets; // offsets are informational; records follow contiguously
  for (let i = 0; i < count; i++) {
    out.push(readCookie(p));
  }
}

function readCookie(p: Reader): BinaryCookie {
  const size = p.u32le();
  if (size > MAX_COOKIE_SIZE) {
    throw new Error(`binarycookies: cookie record too large: ${size}`);
  }
  p.u32le(); // unknown
  const flags = p.u32le();
  p.u32le(); // unknown
  const domainOffset = p.u32le();
  const nameOffset = p.u32le();
  const pathOffset = p.u32le();
  const valueOffset = p.u32le();
  const commentOffset = p.u32le();
  if (p.u32le() !== 0x00000000) {
    throw new Error("binarycookies: invalid cookie end header");
  }
  const expiresRaw = p.f64le();
  const creationRaw = p.f64le();

  // Sanity-check the field layout before trusting it for string lengths.
  const deltas = [
    domainOffset - commentOffset,
    nameOffset - domainOffset,
    pathOffset - nameOffset,
    valueOffset - pathOffset,
    size - valueOffset,
  ];
  if (deltas.some((d) => d < 0 || d > MAX_COOKIE_SIZE)) {
    throw new Error("binarycookies: inconsistent cookie string offsets");
  }

  if (commentOffset !== 0) {
    p.take(domainOffset - commentOffset); // optional comment string
  }
  const domain = trimTerminator(p.take(nameOffset - domainOffset));
  const name = trimTerminator(p.take(pathOffset - nameOffset));
  const path = trimTerminator(p.take(valueOffset - pathOffset));
  const valueRaw = p.take(size - valueOffset);
  const value = trimTerminator(valueRaw);

  return {
    domain,
    name,
    path,
    value,
    secure: (flags & 0x1) !== 0,
    httpOnly: (flags & 0x4) !== 0,
    sameSite: sameSiteFromFlags(flags),
    expires: appleToUnix(expiresRaw),
    creation: appleToUnix(creationRaw),
  };
}

export { appleSecondsToIso };
