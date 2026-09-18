/**
 * Session snapshots — point-in-time captures of the cookie set, diffed by
 * value hash, never by value.
 *
 * A snapshot records each cookie's identity (host+name+path), a short hash
 * of its value, and its expiry. Diffs between snapshots answer "did my
 * session change / rotate / expire?" — which is exactly what an operator
 * needs — while keeping plaintext values out of yet another file.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CookieEntry } from "./types.ts";
import { workspaceLayout, workspaceRoot } from "./workspace.ts";

export interface SnapshotCookie {
  /** host as stored, e.g. ".github.com" */
  host: string;
  name: string;
  path: string;
  /** first 16 hex of sha256(value) — enough to detect change, useless to recover */
  valueHash: string;
  expiresAt: string | null;
  session: boolean;
}

export interface Snapshot {
  id: string;
  label: string;
  capturedAt: string;
  /** domain filter the capture was scoped to, null for everything */
  domain: string | null;
  cookies: SnapshotCookie[];
}

export interface SnapshotDiff {
  added: SnapshotCookie[];
  removed: SnapshotCookie[];
  /** same host+name+path, different valueHash */
  changed: Array<{ before: SnapshotCookie; after: SnapshotCookie }>;
  unchanged: number;
}

/** Default snapshots file lives next to the main store. */
export function defaultSnapshotsFile(home: string = workspaceRoot()): string {
  return home === workspaceRoot() ? workspaceLayout().snapshots : join(home, "snapshots.json");
}

/** sha256 first 16 hex of a cookie value. Values never enter the snapshot. */
export function hashCookieValue(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16);
}

/**
 * Capture a snapshot from live cookie entries. `domain` (optional) filters
 * to host-suffix matches, mirroring the injection scope semantics.
 */
export function captureSnapshot(entries: CookieEntry[], label: string, domain: string | null = null): Snapshot {
  const seen = new Set<string>();
  const cookies: SnapshotCookie[] = [];
  for (const e of entries) {
    if (domain !== null && !hostMatchesDomain(e.host, domain)) continue;
    const key = `${e.host}|${e.name}|${e.path}`;
    if (seen.has(key)) continue; // same cookie via several browsers/profiles: one row
    seen.add(key);
    cookies.push({
      host: e.host,
      name: e.name,
      path: e.path,
      valueHash: hashCookieValue(e.value),
      expiresAt: e.expiresAt,
      session: e.session,
    });
  }
  cookies.sort((a, b) => `${a.host}|${a.name}`.localeCompare(`${b.host}|${b.name}`));
  return {
    id: `snap_${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}_${hashCookieValue(label).slice(0, 6)}`,
    label,
    capturedAt: new Date().toISOString(),
    domain,
    cookies,
  };
}

function hostMatchesDomain(host: string, domain: string): boolean {
  const h = host.replace(/^\./, "").toLowerCase();
  const d = domain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

/** Load all snapshots, oldest first. Missing file = empty history. */
export function loadSnapshots(file: string = defaultSnapshotsFile()): Snapshot[] {
  try {
    if (!existsSync(file)) return [];
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { snapshots?: Snapshot[] };
    return Array.isArray(parsed.snapshots) ? parsed.snapshots : [];
  } catch {
    return []; // unreadable/corrupt: start over rather than fail the capture
  }
}

/** Append a snapshot atomically (tmp + rename), history capped at 100. */
export function saveSnapshot(snapshot: Snapshot, file: string = defaultSnapshotsFile()): void {
  const all = loadSnapshots(file);
  all.push(snapshot);
  const capped = all.slice(-100);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, snapshots: capped }, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}

export function getSnapshot(id: string, file: string = defaultSnapshotsFile()): Snapshot | null {
  return loadSnapshots(file).find((s) => s.id === id || s.label === id) ?? null;
}

/**
 * Diff two snapshots. Identity = host+name+path. A cookie whose value hash
 * changed (rotation) shows up in `changed`, not as remove+add — that
 * distinction is the entire point of snapshots.
 */
export function diffSnapshots(before: Snapshot, after: Snapshot): SnapshotDiff {
  const keyOf = (c: SnapshotCookie): string => `${c.host}|${c.name}|${c.path}`;
  const beforeMap = new Map(before.cookies.map((c) => [keyOf(c), c]));
  const afterMap = new Map(after.cookies.map((c) => [keyOf(c), c]));

  const added: SnapshotCookie[] = [];
  const removed: SnapshotCookie[] = [];
  const changed: SnapshotDiff["changed"] = [];
  let unchanged = 0;

  for (const [key, afterCookie] of afterMap) {
    const beforeCookie = beforeMap.get(key);
    if (beforeCookie === undefined) {
      added.push(afterCookie);
    } else if (beforeCookie.valueHash !== afterCookie.valueHash) {
      changed.push({ before: beforeCookie, after: afterCookie });
    } else {
      unchanged += 1;
    }
  }
  for (const [key, beforeCookie] of beforeMap) {
    if (!afterMap.has(key)) removed.push(beforeCookie);
  }
  return { added, removed, changed, unchanged };
}

/** One-line human summary of a diff, for CLI output. */
export function summarizeDiff(diff: SnapshotDiff): string {
  const parts = [
    `${diff.unchanged} unchanged`,
    `${diff.added.length} added`,
    `${diff.removed.length} removed`,
    `${diff.changed.length} changed`,
  ];
  return parts.join(", ");
}
