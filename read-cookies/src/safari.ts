/**
 * Safari cookie extraction from Cookies.binarycookies. Safari sandboxes its
 * data on modern macOS, so the file hides inside its container; reading it
 * requires Full Disk Access for the host terminal. No decryption needed —
 * values are plaintext in the file.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { CookieEntry, ExtractOptions } from "./types.ts";
import type { BrowserDef } from "./browsers.ts";
import { unixSecondsToIso } from "./time.ts";
import { decodeBinaryCookiesPartial } from "./binarycookies.ts";
import { matchesFilters, applyLimit } from "./filter.ts";

function candidatePaths(): string[] {
  const home = homedir();
  return [
    join(home, "Library", "Containers", "com.apple.Safari", "Data", "Library", "Cookies", "Cookies.binarycookies"),
    join(home, "Library", "Cookies", "Cookies.binarycookies"),
    join("/Library", "Cookies", "Cookies.binarycookies"),
  ];
}

export function safariCookiePath(): string | null {
  for (const p of candidatePaths()) {
    if (existsSync(p)) return p;
  }
  return null;
}

export function countSafariCookies(): { count: number | null; error?: string } {
  const path = safariCookiePath();
  if (path === null) return { count: null };
  try {
    return { count: decodeBinaryCookiesPartial(readFileSync(path)).cookies.length };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      return { count: null, error: `${path}: ${code} — macOS protects Safari data; grant Full Disk Access to the host terminal app` };
    }
    return { count: null, error: `${path}: failed to parse (${err instanceof Error ? err.message : String(err)})` };
  }
}

export function extractSafariCookies(browser: BrowserDef, options: ExtractOptions): { cookies: CookieEntry[]; errors: string[] } {
  const errors: string[] = [];
  const path = safariCookiePath();
  if (path === null) {
    return { cookies: [], errors };
  }
  try {
    const { cookies: decoded, errors: parseErrors } = decodeBinaryCookiesPartial(readFileSync(path));
    for (const e of parseErrors) errors.push(`${path}: ${e}`);
    const cookies: CookieEntry[] = decoded.map((c) => {      const expiresAt = unixSecondsToIso(c.expires);
      return {
        browser: browser.key,
        profile: "default",
        host: c.domain,
        name: c.name,
        value: c.value,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        createdAt: unixSecondsToIso(c.creation),
        expiresAt,
        session: expiresAt === null,
      };
    }).filter((entry) => matchesFilters(entry, options));
    return { cookies: applyLimit(cookies, options.limit), errors };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      errors.push(`${path}: ${code} — macOS protects Safari data; grant Full Disk Access to the host terminal app`);
    } else {
      errors.push(`failed to parse ${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { cookies: [], errors };
  }
}
