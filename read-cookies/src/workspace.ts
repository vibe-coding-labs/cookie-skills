/**
 * Workspace — the single source of truth for every on-disk path.
 *
 * The workspace is a hidden directory under the user's home
 * (`~/.read-cookies`, overridable with READ_COOKIES_HOME for tests and
 * multi-instance setups). Everything the platform persists lives there:
 * the audit log (JSONL + optional DuckDB analytics copy), policy and usage
 * files, the encrypted credential stores, session snapshots, agent
 * credentials, pending authorization requests, keepalive history and the
 * daemon pid file.
 *
 * RULES (learned the hard way — see the STORE_FILE incident):
 *   - paths are FUNCTIONS, never module-load-frozen constants, so
 *     READ_COOKIES_HOME set later (tests) still wins;
 *   - every module resolves its defaults through this module instead of
 *     re-deriving the home directory;
 *   - nothing here imports feature modules (no cycles).
 */

import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The hidden workspace root under the user's home directory. */
export function workspaceRoot(home: string = process.env.READ_COOKIES_HOME ?? join(homedir(), ".read-cookies")): string {
  return home;
}

export interface WorkspaceLayout {
  root: string;
  /** audit trail: JSONL source of truth (+ one rotated generation) */
  auditLog: string;
  auditRotated: string;
  /** optional DuckDB analytics copy of the audit trail */
  auditDuckdb: string;
  /** authorization state */
  policy: string;
  usage: string;
  /** daemon bearer token */
  token: string;
  /** daemon pid/port bookkeeping */
  daemonPid: string;
  /** encrypted credential stores */
  store: string;
  storeKey: string;
  agentsDir: string;
  /** named stores live at store.<name>.json — exposed as a helper */
  namedStore: (name: string) => string;
  /** session snapshots */
  snapshots: string;
  /** keepalive job definitions + history ring */
  keepaliveJobs: string;
  keepaliveHistory: string;
  /** launchd service stderr capture */
  daemonStderr: string;
  /** pending authorization requests */
  authorizeDir: string;
}

export function workspaceLayout(root: string = workspaceRoot()): WorkspaceLayout {
  return {
    root,
    auditLog: join(root, "audit.log"),
    auditRotated: join(root, "audit.log.1"),
    auditDuckdb: join(root, "audit.duckdb"),
    policy: join(root, "policy.json"),
    usage: join(root, "usage.json"),
    token: join(root, "token"),
    daemonPid: join(root, "daemon.json"),
    store: join(root, "store.json"),
    storeKey: join(root, "store.key"),
    agentsDir: join(root, "agents"),
    namedStore: (name: string) => join(root, `store.${name}.json`),
    snapshots: join(root, "snapshots.json"),
    keepaliveJobs: join(root, "keepalive.json"),
    keepaliveHistory: join(root, "keepalive-history.json"),
    daemonStderr: join(root, "daemon.stderr.log"),
    authorizeDir: join(root, "authorize"),
  };
}

/** Create the workspace skeleton (0700 dirs). Safe to call repeatedly. */
export function ensureWorkspace(root: string = workspaceRoot()): WorkspaceLayout {
  const layout = workspaceLayout(root);
  for (const dir of [layout.root, layout.agentsDir, layout.authorizeDir]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return layout;
}

export interface StorageEntryInfo {
  name: string;
  path: string;
  exists: boolean;
  bytes: number | null;
}

export interface StorageStatus {
  root: string;
  files: StorageEntryInfo[];
  duckdb: { driverAvailable: boolean; file: string; fileExists: boolean };
}

/**
 * Point-in-time view of what is on disk. DuckDB driver availability is
 * reported so `storage status` can explain what the analytics layer will
 * do before anyone runs `audit sync`.
 */
export function storageStatus(root: string = workspaceRoot(), duckdbDriverAvailable = false): StorageStatus {
  const layout = workspaceLayout(root);
  const files: StorageEntryInfo[] = [];
  const add = (name: string, path: string): void => {
    let bytes: number | null = null;
    let exists = false;
    try {
      if (existsSync(path)) {
        exists = true;
        bytes = statSync(path).size;
      }
    } catch { /* raced away — report as missing */ }
    files.push({ name, path, exists, bytes });
  };
  add("audit.log", layout.auditLog);
  add("audit.log.1", layout.auditRotated);
  add("audit.duckdb", layout.auditDuckdb);
  add("policy.json", layout.policy);
  add("usage.json", layout.usage);
  add("token", layout.token);
  add("daemon.json", layout.daemonPid);
  add("store.json", layout.store);
  add("snapshots.json", layout.snapshots);
  add("keepalive.json", layout.keepaliveJobs);
  add("keepalive-history.json", layout.keepaliveHistory);
  return {
    root,
    files,
    duckdb: {
      driverAvailable: duckdbDriverAvailable,
      file: layout.auditDuckdb,
      fileExists: existsSync(layout.auditDuckdb),
    },
  };
}
