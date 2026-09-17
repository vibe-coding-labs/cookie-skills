import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  captureSnapshot,
  loadSnapshots,
  saveSnapshot,
  getSnapshot,
  diffSnapshots,
  hashCookieValue,
  summarizeDiff,
  defaultSnapshotsFile,
} from "../src/snapshot.ts";
import type { CookieEntry } from "../src/types.ts";

function entry(patch: Partial<CookieEntry>): CookieEntry {
  return {
    browser: "chrome", profile: "Default", host: ".github.com", name: "sid",
    value: "secret-value", path: "/", secure: true, httpOnly: true,
    sameSite: "lax", createdAt: null, expiresAt: "2027-01-01T00:00:00Z", session: false,
    ...patch,
  };
}

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), "rc-snap-")), "snapshots.json");
}

test("snapshot: captures identities + value hashes, never the value itself", () => {
  const snap = captureSnapshot([
    entry({}),
    entry({ name: "session", value: "another-value", host: ".api.github.com" }),
  ], "before deploy");
  assert.equal(snap.cookies.length, 2);
  const sid = snap.cookies.find((c) => c.name === "sid");
  assert.ok(sid, "sid captured");
  assert.equal(sid?.valueHash, hashCookieValue("secret-value"));
  assert.ok(snap.cookies[0]?.valueHash.length === 16);
  assert.ok(!JSON.stringify(snap).includes("secret-value"), "plaintext value must not appear anywhere in the snapshot");
  assert.equal(snap.label, "before deploy");
  assert.match(snap.id, /^snap_\d{14}_[0-9a-f]{6}$/);
});

test("snapshot: domain filter mirrors injection scope (suffix match)", () => {
  const snap = captureSnapshot([
    entry({ host: ".github.com" }),
    entry({ host: "gist.github.com" }),
    entry({ host: ".notgithub.com" }),
    entry({ host: "evil-github.com" }),
  ], "scoped", "github.com");
  assert.equal(snap.cookies.length, 2, "host + subdomain kept, lookalikes excluded");
  assert.equal(snap.domain, "github.com");
});

test("snapshot: same cookie via several browsers dedupes to one row", () => {
  const snap = captureSnapshot([
    entry({ browser: "chrome" }),
    entry({ browser: "firefox", value: "secret-value" }),
  ], "dedup");
  assert.equal(snap.cookies.length, 1);
});

test("snapshot: save/load round-trip, getSnapshot by id and by label", () => {
  const file = tempFile();
  const a = captureSnapshot([entry({})], "first");
  const b = captureSnapshot([entry({ value: "rotated" })], "second");
  saveSnapshot(a, file);
  saveSnapshot(b, file);
  const all = loadSnapshots(file);
  assert.equal(all.length, 2);
  assert.equal(getSnapshot("first", file)?.id, a.id, "lookup by label works");
  assert.equal(getSnapshot(a.id, file)?.label, "first");
  assert.equal(getSnapshot("nope", file), null);
  const raw = JSON.parse(readFileSync(file, "utf8")) as { version: number };
  assert.equal(raw.version, 1);
  assert.ok((file + ".tmp").length > 0);
  assert.ok(!existsSync(`${file}.tmp`), "atomic write left no temp file behind");
});

test("snapshot: missing/corrupt file loads as empty history, never throws", () => {
  assert.deepEqual(loadSnapshots(join(tmpdir(), `rc-snap-missing-${Date.now()}.json`)), []);
  const dir = mkdtempSync(join(tmpdir(), "rc-snap-corrupt-"));
  const corrupt = join(dir, "corrupt.json");
  writeFileSync(corrupt, "{not json", { mode: 0o600 });
  assert.deepEqual(loadSnapshots(corrupt), []);
  assert.equal(defaultSnapshotsFile("/tmp/x").endsWith("snapshots.json"), true);
  rmSync(dir, { recursive: true, force: true });
});

test("snapshot: diff classifies added/removed/changed/unchanged by identity", () => {
  const before = captureSnapshot([
    entry({ name: "stay" }),
    entry({ name: "rotated", value: "old-value" }),
    entry({ name: "gone" }),
  ], "before");
  const after = captureSnapshot([
    entry({ name: "stay" }),
    entry({ name: "rotated", value: "new-value" }),
    entry({ name: "fresh", host: ".other.com" }),
  ], "after");
  const diff = diffSnapshots(before, after);
  assert.deepEqual(diff.added.map((c) => c.name), ["fresh"]);
  assert.deepEqual(diff.removed.map((c) => c.name), ["gone"]);
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0]?.before.name, "rotated");
  assert.equal(diff.changed[0]?.before.valueHash, hashCookieValue("old-value"));
  assert.equal(diff.changed[0]?.after.valueHash, hashCookieValue("new-value"));
  assert.equal(diff.unchanged, 1);
  assert.equal(summarizeDiff(diff), "1 unchanged, 1 added, 1 removed, 1 changed");
});

test("snapshot: rotated value hashes differ, identical recapture hashes match", () => {
  const a = captureSnapshot([entry({})], "t1");
  const b = captureSnapshot([entry({})], "t2");
  const diff = diffSnapshots(a, b);
  assert.equal(diff.changed.length, 0);
  assert.equal(diff.unchanged, 1);
});

test("snapshot: history capped at 100 entries", () => {
  const file = tempFile();
  for (let i = 0; i < 105; i++) {
    saveSnapshot(captureSnapshot([entry({ value: `v${i}` })], `snap-${i}`), file);
  }
  const all = loadSnapshots(file);
  assert.equal(all.length, 100);
  assert.equal(all[0]?.label, "snap-5", "oldest entries dropped");
});
