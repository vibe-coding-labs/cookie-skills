import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STARS_CACHE_KEY,
  STARS_TTL_MS,
  loadStars,
  readStarsCache,
  writeStarsCache,
} from "../src/lib/githubStars.ts";

/** Minimal in-memory stand-in for localStorage. */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    storage: {
      getItem: (k: string) => (data.has(k) ? (data.get(k) as string) : null),
      setItem: (k: string, v: string) => void data.set(k, v),
    },
  };
}

const NOW = 1_700_000_000_000;

function cacheEntry(stars: number, fetchedAt: number): Record<string, string> {
  return { [STARS_CACHE_KEY]: JSON.stringify({ stars, fetchedAt }) };
}

test("readStarsCache: 坏数据一律当作没有缓存", () => {
  const { storage } = memoryStorage({
    [STARS_CACHE_KEY]: "not json",
  });
  assert.equal(readStarsCache(storage, NOW), null);

  const broken = memoryStorage({ [STARS_CACHE_KEY]: JSON.stringify({ stars: -1, fetchedAt: NOW }) });
  assert.equal(readStarsCache(broken.storage, NOW), null);

  const missing = memoryStorage({ [STARS_CACHE_KEY]: JSON.stringify({ stars: 3 }) });
  assert.equal(readStarsCache(missing.storage, NOW), null);
});

test("readStarsCache: storage 抛错时不让页面崩", () => {
  const storage = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {},
  };
  assert.equal(readStarsCache(storage, NOW), null);
});

test("writeStarsCache: 写入可读回，setItem 抛错也吞掉", () => {
  const { storage } = memoryStorage();
  const written = writeStarsCache(storage, 42, NOW);
  assert.deepEqual(written, { stars: 42, fetchedAt: NOW });
  assert.deepEqual(readStarsCache(storage, NOW), { stars: 42, fetchedAt: NOW });

  const throwing = {
    getItem: () => null,
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  assert.deepEqual(writeStarsCache(throwing, 42, NOW), { stars: 42, fetchedAt: NOW });
});

test("1 小时内的缓存命中：完全不发请求", async () => {
  const { storage } = memoryStorage(cacheEntry(120, NOW - STARS_TTL_MS + 1));
  let calls = 0;
  const result = await loadStars({
    storage,
    now: () => NOW,
    fetchStars: async () => {
      calls += 1;
      return 999;
    },
  });
  assert.deepEqual(result, { stars: 120, source: "cache" });
  assert.equal(calls, 0);
});

test("缓存过期：请求一次并写回新值", async () => {
  const { storage } = memoryStorage(cacheEntry(120, NOW - STARS_TTL_MS - 1));
  let calls = 0;
  const result = await loadStars({
    storage,
    now: () => NOW,
    fetchStars: async () => {
      calls += 1;
      return 121;
    },
  });
  assert.deepEqual(result, { stars: 121, source: "network" });
  assert.equal(calls, 1);
  assert.deepEqual(readStarsCache(storage, NOW), { stars: 121, fetchedAt: NOW });
});

test("没有缓存：请求一次", async () => {
  const { storage } = memoryStorage();
  const result = await loadStars({
    storage,
    now: () => NOW,
    fetchStars: async () => 7,
  });
  assert.deepEqual(result, { stars: 7, source: "network" });
});

test("请求失败但有过期缓存：展示旧值，且不覆盖缓存", async () => {
  const old = NOW - STARS_TTL_MS * 5;
  const { storage } = memoryStorage(cacheEntry(88, old));
  const result = await loadStars({
    storage,
    now: () => NOW,
    fetchStars: async () => {
      throw new Error("429 rate limited");
    },
  });
  assert.deepEqual(result, { stars: 88, source: "fallback" });
  assert.deepEqual(readStarsCache(storage, NOW), { stars: 88, fetchedAt: old });
});

test("请求失败且无缓存：stars 为 null，不写缓存", async () => {
  const { storage } = memoryStorage();
  const result = await loadStars({
    storage,
    now: () => NOW,
    fetchStars: async () => {
      throw new Error("offline");
    },
  });
  assert.deepEqual(result, { stars: null, source: "none" });
  assert.equal(readStarsCache(storage, NOW), null);
});

test("请求返回非法数字：按失败处理，回退到缓存", async () => {
  const old = NOW - STARS_TTL_MS * 2;
  const { storage } = memoryStorage(cacheEntry(55, old));
  for (const bad of [NaN, -3, Infinity, 1.5]) {
    const result = await loadStars({
      storage,
      now: () => NOW,
      fetchStars: async () => bad,
    });
    assert.deepEqual(result, { stars: 55, source: "fallback" });
  }
});
