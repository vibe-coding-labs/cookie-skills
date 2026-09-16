/**
 * Timestamp conversions for the three epochs browsers use:
 * - Chromium: microseconds since 1601-01-01 UTC (Windows epoch)
 * - Firefox:  seconds (expiry) and microseconds (creation) since Unix epoch
 * - Safari:   float64 seconds since 2001-01-01 UTC (Apple/Core Data epoch)
 * All functions return ISO 8601 UTC strings, or null when unknown/invalid.
 */

const CHROMIUM_EPOCH_OFFSET_US = 11644473600000000n;
/** Apple epoch (2001-01-01) in Unix seconds */
const APPLE_EPOCH_OFFSET_S = 978307200;

function toIso(unixMs: number): string | null {
  if (!Number.isFinite(unixMs)) return null;
  const d = new Date(unixMs);
  if (Number.isNaN(d.getTime())) return null;
  const year = d.getUTCFullYear();
  if (year < 1970 || year > 9999) return null;
  return d.toISOString();
}

/**
 * Chromium cookie DB stores microseconds since 1601 as INTEGER columns whose
 * raw values (~1.3e16) exceed 2^53 — node:sqlite therefore surfaces them as
 * bigint (setReadBigInts). Subtract the epoch offset in bigint space first so
 * the result fits exactly, then convert. Values that would overflow even the
 * µs range are treated as nanoseconds.
 */
export function chromiumToIso(epoch: number | bigint | null | undefined): string | null {
  if (epoch === null || epoch === undefined) return null;
  let us = typeof epoch === "bigint" ? epoch : BigInt(Math.trunc(epoch));
  if (us <= 0n) return null;
  // µs value for year 9999 is ~2.53e17; beyond that assume ns.
  if (us > 25340230079900000n) {
    us = us / 1000n;
    if (us <= 0n) return null;
  }
  const unixMs = Number(us - CHROMIUM_EPOCH_OFFSET_US) / 1000;
  return toIso(unixMs);
}

/** Generic Unix-seconds → ISO (used for Safari's already-converted timestamps). */
export function unixSecondsToIso(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || seconds <= 0) return null;
  return toIso(seconds * 1000);
}

/** Firefox moz_cookies.expiry: seconds since Unix epoch. */
export function firefoxSecondsToIso(seconds: number | null | undefined): string | null {
  return unixSecondsToIso(seconds);
}

/** Firefox moz_cookies.creationTime/lastAccessed: microseconds (PRTime) since Unix epoch. */
export function firefoxMicrosToIso(micros: number | null | undefined): string | null {
  if (micros === null || micros === undefined || micros <= 0) return null;
  return toIso(micros / 1000);
}

/** Safari binarycookies stores float64 seconds since Apple epoch (2001-01-01). */
export function appleSecondsToIso(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
  const unixMs = (seconds + APPLE_EPOCH_OFFSET_S) * 1000;
  return toIso(unixMs);
}

/** ISO string (or null) back to Unix seconds for Netscape-format output. */
export function isoToUnixSeconds(iso: string | null): number {
  if (iso === null) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000);
}
