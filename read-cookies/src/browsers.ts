/**
 * Registry of browsers this skill knows how to read on macOS, with the same
 * data-dir layout HackBrowserData's browser_darwin.go maps out.
 */
import { homedir } from "node:os";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ProfileInfo } from "./types.ts";

export interface BrowserDef {
  key: string;
  name: string;
  kind: "chromium" | "firefox" | "safari";
  userDataDir: string;
  /** Keychain account for the "Safe Storage" item; null for non-Chromium */
  keychainAccount: string | null;
  /** Keychain service label ("<label> Safe Storage") used as fallback lookup */
  keychainService: string | null;
}

function home(...parts: string[]): string {
  return join(homedir(), ...parts);
}

export const BROWSERS: BrowserDef[] = [
  { key: "chrome", name: "Google Chrome", kind: "chromium", userDataDir: home("Library", "Application Support", "Google", "Chrome"), keychainAccount: "Chrome", keychainService: "Chrome" },
  { key: "chrome-beta", name: "Google Chrome Beta", kind: "chromium", userDataDir: home("Library", "Application Support", "Google", "Chrome Beta"), keychainAccount: "Chrome", keychainService: "Chrome" },
  { key: "edge", name: "Microsoft Edge", kind: "chromium", userDataDir: home("Library", "Application Support", "Microsoft Edge"), keychainAccount: "Microsoft Edge", keychainService: "Microsoft Edge" },
  { key: "brave", name: "Brave", kind: "chromium", userDataDir: home("Library", "Application Support", "BraveSoftware", "Brave-Browser"), keychainAccount: "Brave", keychainService: "Brave" },
  { key: "chromium", name: "Chromium", kind: "chromium", userDataDir: home("Library", "Application Support", "Chromium"), keychainAccount: "Chromium", keychainService: "Chromium" },
  { key: "arc", name: "Arc", kind: "chromium", userDataDir: home("Library", "Application Support", "Arc", "User Data"), keychainAccount: "Arc", keychainService: "Arc" },
  { key: "opera", name: "Opera", kind: "chromium", userDataDir: home("Library", "Application Support", "com.operasoftware.Opera"), keychainAccount: "Opera", keychainService: "Opera" },
  { key: "opera-gx", name: "OperaGX", kind: "chromium", userDataDir: home("Library", "Application Support", "com.operasoftware.OperaGX"), keychainAccount: "Opera", keychainService: "Opera" },
  { key: "vivaldi", name: "Vivaldi", kind: "chromium", userDataDir: home("Library", "Application Support", "Vivaldi"), keychainAccount: "Vivaldi", keychainService: "Vivaldi" },
  { key: "yandex", name: "Yandex Browser", kind: "chromium", userDataDir: home("Library", "Application Support", "Yandex", "YandexBrowser"), keychainAccount: "Yandex", keychainService: "Yandex" },
  { key: "coccoc", name: "CocCoc", kind: "chromium", userDataDir: home("Library", "Application Support", "Coccoc"), keychainAccount: "CocCoc", keychainService: "CocCoc" },
  { key: "firefox", name: "Firefox", kind: "firefox", userDataDir: home("Library", "Application Support", "Firefox", "Profiles"), keychainAccount: null, keychainService: null },
  { key: "safari", name: "Safari", kind: "safari", userDataDir: home("Library"), keychainAccount: null, keychainService: null },
];

export function findBrowser(key: string): BrowserDef | undefined {
  const lower = key.toLowerCase();
  return BROWSERS.find((b) => b.key === lower);
}

/**
 * Chromium cookie DBs live at <userDataDir>/<profile>/Network/Cookies
 * (Chrome 96+) or <userDataDir>/<profile>/Cookies (older); some Opera
 * builds keep a flat <userDataDir>/Cookies. Scan the data dir itself plus
 * its first-level subdirectories for either layout.
 */
export function chromiumCookieDbPaths(userDataDir: string): { profile: string; dbPath: string }[] {
  const found: { profile: string; dbPath: string }[] = [];
  const check = (dir: string, profile: string): void => {
    for (const rel of ["Network/Cookies", "Cookies"]) {
      const dbPath = join(dir, ...rel.split("/"));
      if (existsSync(dbPath)) {
        found.push({ profile, dbPath });
        return;
      }
    }
  };
  check(userDataDir, "Default");
  // Flat single-profile layout (some Opera builds): no profile subdirs to scan.
  if (found.length > 0) return found;
  let entries: string[] = [];
  try {
    entries = readdirSync(userDataDir);
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = join(userDataDir, entry);
    try {
      if (!statSync(full).isDirectory()) continue;
    } catch {
      continue;
    }
    check(full, entry);
  }
  return found;
}
