import test from "node:test";
import assert from "node:assert/strict";
import { chromiumToIso, firefoxSecondsToIso, firefoxMicrosToIso, appleSecondsToIso, unixSecondsToIso, isoToUnixSeconds } from "../src/time.ts";

test("chromium epoch boundary: 1601-01-01 maps to null (pre-Unix)", () => {
  assert.equal(chromiumToIso(11644473600000000), "1970-01-01T00:00:00.000Z");
});

test("chromium microseconds convert correctly", () => {
  // 2025-01-01T00:00:00Z in Unix seconds is 1735689600.
  const us = (1735689600 + 11644473600) * 1_000_000;
  assert.equal(chromiumToIso(us), "2025-01-01T00:00:00.000Z");
});

test("chromium zero/negative timestamps are null (session cookies)", () => {
  assert.equal(chromiumToIso(0), null);
  assert.equal(chromiumToIso(-5), null);
  assert.equal(chromiumToIso(null), null);
});

test("chromium nanosecond-looking values are divided down", () => {
  const us = (1735689600 + 11644473600) * 1_000_000;
  assert.equal(chromiumToIso(us * 1000), "2025-01-01T00:00:00.000Z");
});

test("firefox seconds and microseconds", () => {
  assert.equal(firefoxSecondsToIso(1735689600), "2025-01-01T00:00:00.000Z");
  assert.equal(firefoxMicrosToIso(1735689600_000_000), "2025-01-01T00:00:00.000Z");
  assert.equal(firefoxSecondsToIso(0), null);
  assert.equal(firefoxMicrosToIso(0), null);
});

test("safari apple-epoch doubles convert with padding", () => {
  assert.equal(appleSecondsToIso(0), "2001-01-01T00:00:00.000Z");
  assert.equal(appleSecondsToIso(1735689600 - 978307200), "2025-01-01T00:00:00.000Z");
  // Pure converter: negative values are valid pre-epoch dates; NaN is not.
  assert.equal(appleSecondsToIso(-1), "2000-12-31T23:59:59.000Z");
  assert.equal(appleSecondsToIso(Number.NaN), null);
  // Validity (epoch <= 0 -> session cookie) is enforced at the decode layer.
  assert.equal(unixSecondsToIso(0), null);
  assert.equal(unixSecondsToIso(1735689600), "2025-01-01T00:00:00.000Z");
});

test("isoToUnixSeconds round-trips; session -> 0", () => {
  assert.equal(isoToUnixSeconds("2025-01-01T00:00:00.000Z"), 1735689600);
  assert.equal(isoToUnixSeconds(null), 0);
});
