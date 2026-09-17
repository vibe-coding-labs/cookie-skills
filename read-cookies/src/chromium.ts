/**
 * Chromium-family cookie extraction: locate profile DBs, copy them out of the
 * running browser's lock, pull rows, and decrypt encrypted_value with the
 * Keychain-derived key.
 */
import type { DatabaseSync } from "node:sqlite";
import type { CookieEntry, ExtractOptions } from "./types.ts";
import type { BrowserDef } from "./browsers.ts";
import { chromiumCookieDbPaths } from "./browsers.ts";
import { deriveKey, decryptCookieValue } from "./crypto.ts";
import { getSafeStorageSecret } from "./keychain.ts";
import { chromiumToIso } from "./time.ts";
import { withSqliteCopy, tableExists, prepareBigInt, pragmaTableColumns, asNumber, asInt, asString, asBuffer } from "./sqlite.ts";
import { matchesFilters, applyLimit } from "./filter.ts";

const COOKIE_QUERY = `SELECT name, value, encrypted_value, host_key, path,
  creation_utc, expires_utc, is_secure, is_httponly, samesite FROM cookies`;

const COOKIE_QUERY_NO_CREATION = `SELECT name, value, encrypted_value, host_key, path,
  expires_utc, is_secure, is_httponly, samesite FROM cookies`;

interface RawRow {
  [column: string]: unknown;
}

function sameSiteName(code: number): CookieEntry["sameSite"] {
  switch (code) {
    case 0:
      return "none";
    case 1:
      return "lax";
    case 2:
      return "strict";
    default:
      return "unspecified";
  }
}

function rowToEntry(row: RawRow, browserKey: string, profile: string, hasCreation: boolean): CookieEntry {
  const expiresUs = asNumber(row["expires_utc"]);
  const createdAt = hasCreation ? chromiumToIso(asNumber(row["creation_utc"])) : null;
  const expiresAt = chromiumToIso(expiresUs);
  const encrypted = asBuffer(row["encrypted_value"]);
  // Unencrypted fallback: some forks leave encrypted_value empty and fill value.
  const plainFallback = encrypted.length === 0 ? asString(row["value"]) : null;
  return {
    browser: browserKey,
    profile,
    host: asString(row["host_key"]),
    name: asString(row["name"]),
    value: plainFallback ?? "",
    path: asString(row["path"]),
    secure: asInt(row["is_secure"]) !== 0,
    httpOnly: asInt(row["is_httponly"]) !== 0,
    sameSite: row["samesite"] === undefined ? "unspecified" : sameSiteName(asInt(row["samesite"])),
    createdAt,
    expiresAt,
    session: expiresAt === null,
  };
}

/** All cookie columns the reader understands; ancient schemas may lack some. */
const COOKIE_COLUMNS = ["name", "value", "encrypted_value", "host_key", "path", "creation_utc", "expires_utc", "is_secure", "is_httponly", "samesite"] as const;

/**
 * Schema drift tolerance: select only the columns that actually exist instead
 * of failing the whole profile; falls back to the historical try-both queries
 * when PRAGMA yields nothing usable.
 */
function queryRows(db: DatabaseSync): { rows: RawRow[]; hasCreation: boolean } {
  const present = new Set(pragmaTableColumns(db, "cookies"));
  if (present.size > 0) {
    const columns = COOKIE_COLUMNS.filter((c) => present.has(c));
    if (columns.length > 0) {
      return {
        rows: prepareBigInt(db, `SELECT ${columns.join(", ")} FROM cookies`).all() as RawRow[],
        hasCreation: present.has("creation_utc"),
      };
    }
  }
  try {
    return { rows: prepareBigInt(db, COOKIE_QUERY).all() as RawRow[], hasCreation: true };
  } catch {
    return { rows: prepareBigInt(db, COOKIE_QUERY_NO_CREATION).all() as RawRow[], hasCreation: false };
  }
}

/** Map rows to entries one by one; a malformed row is skipped and reported, never fatal. */
function mapRowsSafe(rows: RawRow[], browserKey: string, profile: string, hasCreation: boolean): { entries: CookieEntry[]; rowErrors: string[] } {
  const entries: CookieEntry[] = [];
  const rowErrors: string[] = [];
  for (const row of rows) {
    try {
      entries.push(rowToEntry(row, browserKey, profile, hasCreation));
    } catch (err) {
      if (rowErrors.length < 5) {
        rowErrors.push(`${profile}: skipped malformed cookie row: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return { entries, rowErrors };
}

export function countChromiumCookies(dbPath: string): number | null {
  try {
    return withSqliteCopy(dbPath, (db) => {
      const row = prepareBigInt(db, "SELECT COUNT(*) AS n FROM cookies").get() as RawRow | undefined;
      return row ? asInt(row["n"]) : null;
    });
  } catch {
    return null;
  }
}

/**
 * Count cookies matching the filters WITHOUT decrypting: host/name/expiry
 * filters only touch plaintext columns, so the Keychain is never prompted.
 */
export async function countChromiumCookiesMatching(browser: BrowserDef, options: ExtractOptions): Promise<{ count: number; errors: string[] }> {
  let count = 0;
  const errors: string[] = [];
  for (const { profile, dbPath } of chromiumCookieDbPaths(browser.userDataDir)) {
    if (options.profiles.length > 0 && !options.profiles.includes(profile)) continue;
    try {
      count += withSqliteCopy(dbPath, (db) => {
        if (!tableExists(db, "cookies")) return 0;
        const { rows, hasCreation } = queryRows(db);
        return mapRowsSafe(rows, browser.key, profile, hasCreation).entries
          .filter((entry) => matchesFilters(entry, options)).length;
      });
    } catch (err) {
      errors.push(`${profile}: failed to read cookie DB: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { count, errors };
}

/** How the Safe Storage secret is obtained; overridable for tests/platforms. */
export type SecretGetter = (account: string, service: string) => Promise<Buffer>;

const defaultGetSecret: SecretGetter = (account, service) => getSafeStorageSecret(account, service);

/**
 * Extract (and decrypt) cookies from every matching profile of one Chromium
 * browser. The Keychain secret is only requested when a non-empty
 * encrypted_value actually needs decrypting, so `list`/`--count` runs never
 * trigger a consent dialog.
 */
export async function extractChromiumCookies(
  browser: BrowserDef,
  options: ExtractOptions,
  getSecret: SecretGetter = defaultGetSecret,
): Promise<{ cookies: CookieEntry[]; errors: string[] }> {
  const cookies: CookieEntry[] = [];
  const errors: string[] = [];
  const dbs = chromiumCookieDbPaths(browser.userDataDir);
  if (dbs.length === 0) {
    return { cookies, errors };
  }
  for (const { profile, dbPath } of dbs) {
    if (options.profiles.length > 0 && !options.profiles.includes(profile)) continue;
    let pending: { entry: CookieEntry; encrypted: Buffer }[] = [];
    try {
      pending = withSqliteCopy(dbPath, (db) => {
        if (!tableExists(db, "cookies")) return [];
        const { rows, hasCreation } = queryRows(db);
        // Row-by-row with tolerance: one malformed row (unexpected types,
        // schema drift) is skipped and reported — never fatal for the profile.
        const out: { entry: CookieEntry; encrypted: Buffer }[] = [];
        for (const row of rows) {
          try {
            const entry = rowToEntry(row, browser.key, profile, hasCreation);
            if (!matchesFilters(entry, options)) continue;
            out.push({ entry, encrypted: asBuffer(row["encrypted_value"]) });
          } catch (err) {
            errors.push(`${profile}: skipped malformed cookie row: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        return out;
      });
    } catch (err) {
      errors.push(`${profile}: failed to read cookie DB: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    const needsKey = pending.some((p) => p.encrypted.length > 0 && p.entry.value === "");
    let key: Buffer | null = null;
    if (needsKey) {
      try {
        key = deriveKey(await getSecret(browser.keychainAccount ?? "", browser.keychainService ?? ""));
      } catch (err) {
        errors.push(`${profile}: decryption skipped — ${err instanceof Error ? err.message : String(err)}`);
        pending = pending.filter((p) => p.encrypted.length === 0);
      }
    }
    for (const { entry, encrypted } of pending) {
      if (encrypted.length === 0) {
        cookies.push(entry);
        continue;
      }
      if (key === null) continue;
      const plain = decryptCookieValue(encrypted, key, entry.host);
      if (plain === null) {
        errors.push(`${profile}: failed to decrypt cookie "${entry.name}" for ${entry.host}`);
        continue;
      }
      cookies.push({ ...entry, value: plain.toString("utf8") });
    }
  }
  return { cookies: applyLimit(cookies, options.limit), errors };
}
