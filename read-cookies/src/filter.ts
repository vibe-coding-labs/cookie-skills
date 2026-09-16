/** Shared cookie filtering used by every extractor. */
import type { CookieEntry, ExtractOptions } from "./types.ts";

export function matchHost(host: string, domains: string[]): boolean {
  if (domains.length === 0) return true;
  const normalized = host.replace(/^\./, "").toLowerCase();
  return domains.some((d) => {
    const target = d.toLowerCase().replace(/^\./, "");
    return normalized === target || normalized.endsWith(`.${target}`);
  });
}

export function matchName(name: string, names: string[]): boolean {
  if (names.length === 0) return true;
  return names.includes(name);
}

export function isExpired(entry: CookieEntry, now: number): boolean {
  if (entry.session) return false;
  if (entry.expiresAt === null) return false;
  const ms = Date.parse(entry.expiresAt);
  return !Number.isNaN(ms) && ms <= now;
}

export function matchesFilters(entry: CookieEntry, options: ExtractOptions): boolean {
  if (!matchHost(entry.host, options.domains)) return false;
  if (!matchName(entry.name, options.names)) return false;
  if (!options.includeExpired && isExpired(entry, Date.now())) return false;
  return true;
}

/** Sort by creation time descending (newest first), then trim to the limit. */
export function applyLimit(entries: CookieEntry[], limit: number): CookieEntry[] {
  const sorted = entries.sort((a, b) => {
    const ta = a.createdAt === null ? 0 : Date.parse(a.createdAt);
    const tb = b.createdAt === null ? 0 : Date.parse(b.createdAt);
    return tb - ta;
  });
  if (limit > 0 && sorted.length > limit) {
    return sorted.slice(0, limit);
  }
  return sorted;
}
