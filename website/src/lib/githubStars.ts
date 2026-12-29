/**
 * Star count for the GitHub repo, fetched once and remembered for an hour.
 *
 * The site is static and has no backend, so the count comes straight from the
 * public GitHub API. Three rules shape this module:
 *
 * 1. one request per hour — a fresh cache entry is served without touching
 *    the network at all;
 * 2. a failed request never blanks the badge — the last known value stays on
 *    screen (and stays in the cache, so the next visit shows it again);
 * 3. browser storage is never trusted — anything malformed, or written by a
 *    clock that ran backwards, is treated as "no cache", and every storage
 *    access is wrapped, because a private window or a cleared site can throw.
 *
 * The decision logic is a pure function of (storage, now, fetcher) so it can
 * be tested without a browser — see test/github-stars.test.ts.
 */

export const STARS_TTL_MS = 60 * 60 * 1000;

export const STARS_CACHE_KEY = "read-cookies:github-stars:v1";

/** The repo this badge points at. */
export const REPO_URL = "https://github.com/vibe-coding-labs/cookie-skills";

export const REPO_NAME = "vibe-coding-labs/cookie-skills";

export interface StarsCacheEntry {
  stars: number;
  /** epoch ms of the successful fetch that produced this value */
  fetchedAt: number;
}

/** Where the number on screen came from; kept for tests and the badge's label. */
export type StarsSource = "cache" | "network" | "fallback" | "none";

export interface StarsResult {
  stars: number | null;
  source: StarsSource;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** A star count is valid only as a non-negative safe integer. */
export function isValidStars(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Read the cache entry, or null when there is nothing trustworthy.
 * `now` guards against entries stamped in the future (clock moved back, or a
 * hand-written entry) — those would otherwise never expire.
 */
export function readStarsCache(storage: StorageLike, now: number): StarsCacheEntry | null {
  let raw: string | null;
  try {
    raw = storage.getItem(STARS_CACHE_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;

  const entry = parsed as Partial<StarsCacheEntry>;
  if (!isValidStars(entry.stars)) return null;
  if (typeof entry.fetchedAt !== "number" || !Number.isFinite(entry.fetchedAt)) return null;
  if (entry.fetchedAt > now) return null;

  return { stars: entry.stars, fetchedAt: entry.fetchedAt };
}

/** Write the cache entry; returns the value written. Storage errors are ignored. */
export function writeStarsCache(storage: StorageLike, stars: number, now: number): StarsCacheEntry {
  const entry: StarsCacheEntry = { stars, fetchedAt: now };
  try {
    storage.setItem(STARS_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // quota exceeded / storage disabled: the number still shows this session
  }
  return entry;
}

export interface LoadStarsOptions {
  storage: StorageLike;
  now: () => number;
  fetchStars: () => Promise<number>;
}

export async function loadStars({ storage, now, fetchStars }: LoadStarsOptions): Promise<StarsResult> {
  const at = now();
  const cached = readStarsCache(storage, at);
  if (cached !== null && at - cached.fetchedAt < STARS_TTL_MS) {
    return { stars: cached.stars, source: "cache" };
  }

  try {
    const fresh = await fetchStars();
    if (!isValidStars(fresh)) {
      // a malformed payload is a failure, not a zero
      return { stars: cached?.stars ?? null, source: cached === null ? "none" : "fallback" };
    }
    writeStarsCache(storage, fresh, now());
    return { stars: fresh, source: "network" };
  } catch {
    return { stars: cached?.stars ?? null, source: cached === null ? "none" : "fallback" };
  }
}

/** GET the repo's star count. Throws on any non-2xx or unusable body. */
export async function fetchRepoStars(fetcher: typeof fetch = fetch): Promise<number> {
  const endpoint = "https://api.github.com/repos/vibe-coding-labs/cookie-skills";
  const res = await fetcher(endpoint, {
    headers: { accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`GitHub API responded ${res.status}`);
  const body = (await res.json()) as { stargazers_count?: unknown };
  const stars = body.stargazers_count;
  if (!isValidStars(stars)) throw new Error("GitHub API response has no stargazers_count");
  return stars;
}

/** localStorage when the browser allows it, else an in-memory stand-in. */
export function safeLocalStorage(): StorageLike {
  try {
    const probe = "__read-cookies-stars-probe__";
    window.localStorage.setItem(probe, probe);
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    const memory = new Map<string, string>();
    return {
      getItem: (k) => memory.get(k) ?? null,
      setItem: (k, v) => void memory.set(k, v),
    };
  }
}
