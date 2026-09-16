/**
 * Firefox cookie extraction. Firefox stores cookies UNENCRYPTED in
 * cookies.sqlite (moz_cookies) per profile — no Keychain involved, same as
 * HackBrowserData's firefox extractor. Only the DB is copied to beat file
 * locks while Firefox is running.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { CookieEntry, ExtractOptions } from "./types.ts";
import type { BrowserDef } from "./browsers.ts";
import { firefoxMicrosToIso, firefoxSecondsToIso } from "./time.ts";
import { withSqliteCopy, tableExists, prepareBigInt, asInt, asString } from "./sqlite.ts";
import { matchesFilters, applyLimit } from "./filter.ts";

const FIREFOX_COOKIE_QUERY = `SELECT name, value, host, path,
  creationTime, expiry, isSecure, isHttpOnly, sameSite FROM moz_cookies`;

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
      // Firefox uses 256 when SameSite was not specified via Set-Cookie.
      return "unspecified";
  }
}

export function firefoxProfileDbPaths(userDataDir: string): { profile: string; dbPath: string }[] {
  const found: { profile: string; dbPath: string }[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync(userDataDir);
  } catch {
    return found;
  }
  for (const entry of entries) {
    const dbPath = join(userDataDir, entry, "cookies.sqlite");
    try {
      if (statSync(join(userDataDir, entry)).isDirectory() && existsSync(dbPath)) {
        found.push({ profile: entry, dbPath });
      }
    } catch {
      // unreadable dir entry — skip
    }
  }
  return found;
}

export function countFirefoxCookies(dbPath: string): number | null {
  try {
    return withSqliteCopy(dbPath, (db) => {
      if (!tableExists(db, "moz_cookies")) return null;
      const row = prepareBigInt(db, "SELECT COUNT(*) AS n FROM moz_cookies").get() as RawRow | undefined;
      return row ? asInt(row["n"]) : null;
    });
  } catch {
    return null;
  }
}

export function extractFirefoxCookies(browser: BrowserDef, options: ExtractOptions): { cookies: CookieEntry[]; errors: string[] } {
  const cookies: CookieEntry[] = [];
  const errors: string[] = [];
  for (const { profile, dbPath } of firefoxProfileDbPaths(browser.userDataDir)) {
    if (options.profiles.length > 0 && !options.profiles.includes(profile)) continue;
    try {
      const profileCookies = withSqliteCopy(dbPath, (db) => {
        if (!tableExists(db, "moz_cookies")) return [];
        const rows = prepareBigInt(db, FIREFOX_COOKIE_QUERY).all() as RawRow[];
        const entries: CookieEntry[] = [];
        for (const row of rows) {
          const expiresAt = firefoxSecondsToIso(asInt(row["expiry"]));
          entries.push({
            browser: browser.key,
            profile,
            host: asString(row["host"]),
            name: asString(row["name"]),
            value: asString(row["value"]),
            path: asString(row["path"]),
            secure: asInt(row["isSecure"]) !== 0,
            httpOnly: asInt(row["isHttpOnly"]) !== 0,
            sameSite: sameSiteName(asInt(row["sameSite"])),
            createdAt: firefoxMicrosToIso(asInt(row["creationTime"])),
            expiresAt,
            session: expiresAt === null,
          });
        }
        return entries.filter((entry) => matchesFilters(entry, options));
      });
      cookies.push(...profileCookies);
    } catch (err) {
      errors.push(`${profile}: failed to read cookie DB: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { cookies: applyLimit(cookies, options.limit), errors };
}
