/** A single decrypted cookie, normalized across browsers. */
export interface CookieEntry {
  browser: string;
  profile: string;
  /** host_key / host / domain as stored, e.g. ".github.com" */
  host: string;
  name: string;
  value: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: "none" | "lax" | "strict" | "unspecified";
  /** ISO 8601 UTC, null when unknown/session */
  createdAt: string | null;
  /** ISO 8601 UTC, null for session cookies */
  expiresAt: string | null;
  /** true when the cookie has no expiry (session cookie) */
  session: boolean;
}

export interface ProfileInfo {
  name: string;
  cookiePath: string;
  /** null when counting failed (e.g. locked or permission denied) */
  cookieCount: number | null;
}

export interface BrowserReport {
  key: string;
  name: string;
  kind: "chromium" | "firefox" | "safari";
  userDataDir: string;
  /** Keychain account this browser will prompt for, null when no keychain is involved */
  keychainAccount: string | null;
  detected: boolean;
  profiles: ProfileInfo[];
  /** non-fatal errors encountered while inspecting this browser */
  errors: string[];
}

export interface CookieGroup {
  browser: string;
  profile: string;
  cookies: CookieEntry[];
  /** populated by --count instead of cookies */
  count?: number;
  errors: string[];
}

export interface ExtractOptions {
  /** host suffix match, repeatable (OR semantics) */
  domains: string[];
  /** exact cookie-name match, repeatable (OR semantics) */
  names: string[];
  /** profile-dir name filter, repeatable */
  profiles: string[];
  includeExpired: boolean;
  limit: number;
  redact: boolean;
}
