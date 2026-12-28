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

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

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
  /** workspace manifest (schema version + provenance) */
  manifest: string;
  /** timestamped backups of every workspace file */
  backupsDir: string;
  /** signed tip of the audit hash chain (HMAC) — the external anchor */
  auditAnchor: string;
  /** HMAC key for the audit anchor (0600; fingerprint is reported, never the key) */
  auditAnchorKey: string;
  /** latest externally imported witness of the audit chain tip */
  auditWitness: string;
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
    manifest: join(root, "workspace.json"),
    backupsDir: join(root, "backups"),
    auditAnchor: join(root, "audit-anchor.json"),
    auditAnchorKey: join(root, "audit-anchor.key"),
    auditWitness: join(root, "audit-witness.json"),
  };
}

/** Create the workspace skeleton (0700 dirs). Safe to call repeatedly. */
export function ensureWorkspace(root: string = workspaceRoot()): WorkspaceLayout {
  const layout = workspaceLayout(root);
  for (const dir of [layout.root, layout.agentsDir, layout.authorizeDir]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  writeManifest(layout);
  return layout;
}

export interface WorkspaceManifest {
  version: 1;
  /** first time this workspace was created (survives rewrites) */
  createdAt: string;
  updatedAt: string;
}

/**
 * Create or refresh workspace.json — the manifest marks the layout's schema
 * version so future migrations can detect what a given on-disk workspace
 * holds. createdAt is preserved across refreshes.
 */
export function writeManifest(layout: WorkspaceLayout = workspaceLayout()): WorkspaceManifest {
  let createdAt = new Date().toISOString();
  try {
    if (existsSync(layout.manifest)) {
      const prior = JSON.parse(readFileSync(layout.manifest, "utf8")) as Partial<WorkspaceManifest>;
      if (typeof prior.createdAt === "string") createdAt = prior.createdAt;
    }
  } catch { /* corrupt manifest: start a new one */ }
  const manifest: WorkspaceManifest = { version: 1, createdAt, updatedAt: new Date().toISOString() };
  atomicWriteJson(layout.manifest, manifest);
  return manifest;
}

export function readManifest(layout: WorkspaceLayout = workspaceLayout()): WorkspaceManifest | null {
  try {
    if (!existsSync(layout.manifest)) return null;
    const m = JSON.parse(readFileSync(layout.manifest, "utf8")) as Partial<WorkspaceManifest>;
    return m.version === 1 && typeof m.createdAt === "string"
      ? { version: 1, createdAt: m.createdAt, updatedAt: m.updatedAt ?? m.createdAt }
      : null;
  } catch {
    return null;
  }
}

// ---- atomic write helpers (tmp + rename; same pattern policy/store use) ----

/** Write text atomically: parent dir is created 0700, mode applied before rename. */
export function atomicWriteText(file: string, text: string, mode: number = 0o600): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, file);
}

/** Write pretty JSON atomically (trailing newline, 0600 by default). */
export function atomicWriteJson(file: string, value: unknown, mode: number = 0o600): void {
  atomicWriteText(file, JSON.stringify(value, null, 2) + "\n", mode);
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
export function storageStatus(root: string = workspaceRoot(), duckdbDriverAvailable = false): StorageStatus & { manifest: WorkspaceManifest | null } {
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
  add("audit-anchor.json", layout.auditAnchor);
  add("audit-anchor.key", layout.auditAnchorKey);
  add("audit-witness.json", layout.auditWitness);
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
    manifest: readManifest(layout),
  };
}
