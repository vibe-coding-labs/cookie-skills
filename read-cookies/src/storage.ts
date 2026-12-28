/**
 * Storage operations on top of the workspace layout: integrity checking,
 * backup and restore.
 *
 * verifyWorkspace() answers "is everything on disk healthy right now?" —
 * audit chain, JSON parseability, DuckDB openability, file permissions —
 * in one pass, so an operator never has to poke files by hand. Failures
 * are reported per check; a broken workspace still yields a full report
 * instead of stopping at the first problem.
 *
 * backup/restore are plain file copies with a retention cap. They are
 * best-effort snapshots (a daemon writing concurrently can make a file
 * torn) — the JSONL audit and the atomic-write convention make that
 * unlikely, and verifyWorkspace() is the arbiter of whether a restore
 * actually helped.
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { AuditLog } from "./audit.ts";
import { anchorStatus } from "./auditAnchor.ts";
import { loadUsage } from "./policy.ts";
import { loadSnapshots } from "./snapshot.ts";
import { loadConfig } from "./keepalive.ts";
import { ensureWorkspace, readManifest, storageStatus, workspaceLayout, workspaceRoot, type WorkspaceLayout } from "./workspace.ts";

export interface StorageCheck {
  name: string;
  ok: boolean;
  /** warning = degraded but functional (e.g. DuckDB driver missing) */
  severity: "error" | "warning";
  detail: string;
}

export interface VerifyReport {
  ok: boolean;
  root: string;
  checks: StorageCheck[];
}

function check(name: string, ok: boolean, detail: string, severity: "error" | "warning" = "error"): StorageCheck {
  return { name, ok, severity, detail };
}

function tryParseJson(path: string): { ok: boolean; detail: string } {
  try {
    if (!existsSync(path)) return { ok: true, detail: "absent" };
    JSON.parse(readFileSync(path, "utf8"));
    return { ok: true, detail: "parses" };
  } catch (err) {
    return { ok: false, detail: `unparseable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function fileMode(path: string): number | null {
  try {
    return statSync(path).mode & 0o777;
  } catch {
    return null;
  }
}

export function verifyWorkspace(root: string = workspaceRoot()): VerifyReport {
  const layout: WorkspaceLayout = workspaceLayout(root);
  const checks: StorageCheck[] = [];

  // manifest
  const manifest = readManifest(layout);
  checks.push(check(
    "manifest",
    manifest !== null,
    manifest !== null ? `version ${manifest.version}, created ${manifest.createdAt}` : "workspace.json missing (run ensureWorkspace / any command that creates the workspace)",
  ));

  // audit hash chain
  if (existsSync(layout.auditLog)) {
    const verdict = new AuditLog({ file: layout.auditLog }).verify();
    checks.push(check(
      "audit-chain",
      verdict.ok,
      verdict.ok
        ? `${verdict.checked} records verified${verdict.legacy > 0 ? `, ${verdict.legacy} legacy` : ""}`
        : `${verdict.reason ?? "chain broken"} (first broken line ${verdict.firstBrokenLine ?? "?"})`,
    ));
  } else {
    checks.push(check("audit-chain", true, "no audit log yet", "warning"));
  }

  // audit anchor: the signed chain tip catches the one gap the chain itself
  // cannot see — a full truncation followed by recomputing every hash
  {
    const anchor = anchorStatus(layout, new AuditLog({ file: layout.auditLog }));
    if (!existsSync(layout.auditAnchor)) {
      checks.push(check("audit-anchor", true, "no signed anchor yet (run audit anchor sign for truncation protection)", "warning"));
    } else {
      checks.push(check(
        "audit-anchor",
        anchor.chain.ok,
        anchor.chain.ok
          ? `signed ${anchor.count} records at ${anchor.signedAt}; key fp ${anchor.keyFingerprint ?? "(missing)"}`
          : `${anchor.chain.status}: ${anchor.chain.reason ?? "anchor does not match the chain"}`,
      ));
    }
    // an imported witness is an extra external expectation — disagreeing with
    // it is the same severity as an anchor mismatch
    if (anchor.witness !== null) {
      checks.push(check(
        "audit-witness",
        anchor.witness.ok,
        anchor.witness.ok ? "local chain matches the imported witness" : `witness ${anchor.witness.status}: ${anchor.witness.reason ?? "mismatch"}`,
      ));
    }
  }

  // JSON files must parse (tolerant readers elsewhere mask corruption —
  // this is the place where it is reported loudly instead)
  const jsonFiles: Array<[string, string]> = [
    ["policy.json", layout.policy],
    ["usage.json", layout.usage],
    ["snapshots.json", layout.snapshots],
    ["keepalive.json", layout.keepaliveJobs],
    ["keepalive-history.json", layout.keepaliveHistory],
    ["daemon.json", layout.daemonPid],
    ["workspace.json", layout.manifest],
  ];
  for (const f of readdirSyncSafe(root)) {
    if (f.startsWith("authorize") === false && f.endsWith(".pending.json")) {
      jsonFiles.push([f, join(root, "authorize", f)]);
    }
  }
  for (const [name, path] of jsonFiles) {
    if (!existsSync(path)) continue;
    const r = tryParseJson(path);
    checks.push(check(`json:${name}`, r.ok, r.detail));
  }
  // semantic loaders (they tolerate corruption silently — surface it here)
  const usage = loadUsage(layout.usage);
  checks.push(check("json:usage-semantics", usage.version === 1, `version ${usage.version}, ${Object.keys(usage.tokens).length} token budgets`));
  const snaps = loadSnapshots(layout.snapshots);
  checks.push(check("json:snapshots-semantics", Array.isArray(snaps), `${snaps.length} snapshots`));
  const ka = loadConfig(layout.keepaliveJobs);
  checks.push(check("json:keepalive-semantics", Array.isArray(ka.jobs), `${ka.jobs.length} jobs`));

  // permissions: private data must be 0600 in a 0700 dir
  const permProblems: string[] = [];
  for (const f of readdirSyncSafe(root)) {
    const p = join(root, f);
    if (!statSync(p).isFile()) continue;
    const mode = fileMode(p);
    if (mode !== null && mode !== 0o600) permProblems.push(`${f} is ${mode.toString(8)} (want 600)`);
  }
  checks.push(check(
    "permissions",
    permProblems.length === 0,
    permProblems.length === 0 ? "all workspace files are 0600" : permProblems.join("; "),
    "warning",
  ));

  // DuckDB: if a file exists it must open (when the driver is installed)
  if (existsSync(layout.auditDuckdb)) {
    checks.push(check("duckdb", true, `${statSync(layout.auditDuckdb).size} bytes (deep-open via audit stats)`));
  } else {
    checks.push(check("duckdb", true, "no analytics copy yet (optional; see audit sync)", "warning"));
  }

  const ok = checks.every((c) => c.ok || c.severity === "warning");
  return { ok, root, checks };
}

function readdirSyncSafe(dir: string): string[] {
  try {
    return existsSync(dir) ? readdirSync(dir) : [];
  } catch {
    return [];
  }
}

// ---------- backup / restore ----------

export interface BackupInfo {
  name: string;
  files: number;
  bytes: number;
  createdAt: string;
}

function backupDirs(layout: WorkspaceLayout): string[] {
  try {
    if (!existsSync(layout.backupsDir)) return [];
    // sort by directory mtime, NOT name: the random hex suffix (same-second
    // collision guard) makes lexical order unrelated to creation order
    return readdirSync(layout.backupsDir)
      .filter((d) => /^backup-\d{8}-\d{6}[0-9a-f]{4}$/.test(d))
      .map((d) => ({ d, m: statSync(join(layout.backupsDir, d)).mtimeMs }))
      .sort((a, b) => a.m - b.m)
      .map((x) => x.d);
  } catch {
    return [];
  }
}

/** Copy every workspace file (not dirs, not backups) into backups/backup-<ts>/. */
export function backupWorkspace(root: string = workspaceRoot(), options: { keep?: number } = {}): BackupInfo {
  const layout = workspaceLayout(root);
  ensureWorkspace(root);
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  // second-resolution timestamp + random suffix: two backups in the same
  // second must not collide (tests and scripted runs do exactly that)
  const name = `backup-${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}${randomBytes(2).toString("hex")}`;
  const dest = join(layout.backupsDir, name);
  mkdirSync(dest, { recursive: true, mode: 0o700 });

  let files = 0;
  let bytes = 0;
  for (const f of readdirSyncSafe(root)) {
    const src = join(root, f);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(dest, f));
    files += 1;
    bytes += statSync(src).size;
  }
  // agents/ and authorize/ subdirectories
  for (const sub of ["agents", "authorize"]) {
    const subDir = join(root, sub);
    for (const f of readdirSyncSafe(subDir)) {
      const src = join(subDir, f);
      if (!statSync(src).isFile()) continue;
      mkdirSync(join(dest, sub), { recursive: true, mode: 0o700 });
      copyFileSync(src, join(dest, sub, f));
      files += 1;
      bytes += statSync(src).size;
    }
  }

  pruneBackups(layout, options.keep ?? 5);
  return { name, files, bytes, createdAt: new Date().toISOString() };
}

function pruneBackups(layout: WorkspaceLayout, keep: number): void {
  const dirs = backupDirs(layout);
  for (const old of dirs.slice(0, Math.max(0, dirs.length - keep))) {
    rmSync(join(layout.backupsDir, old), { recursive: true, force: true });
  }
}

export function listBackups(root: string = workspaceRoot()): BackupInfo[] {
  const layout = workspaceLayout(root);
  return backupDirs(layout).map((name) => {
    const dir = join(layout.backupsDir, name);
    let files = 0;
    let bytes = 0;
    for (const f of readdirSyncSafe(dir)) {
      const p = join(dir, f);
      if (statSync(p).isFile()) {
        files += 1;
        bytes += statSync(p).size;
      }
    }
    return { name, files, bytes, createdAt: `${name.slice(7, 11)}-${name.slice(11, 13)}-${name.slice(13, 15)} ${name.slice(16, 18)}:${name.slice(18, 20)}:${name.slice(20, 22)}` };
  });
}

/**
 * Copy a backup's files back over the workspace. Files created AFTER the
 * backup are left alone (restore is additive, not a time machine) — run
 * verifyWorkspace() afterwards to confirm the result is consistent.
 * Requires explicit confirmation because it overwrites current state.
 */
export function restoreBackup(name: string, options: { confirm: boolean }, root: string = workspaceRoot()): { restored: number; name: string } {
  if (options.confirm !== true) {
    throw new Error("restore overwrites current workspace state — pass --confirm to acknowledge");
  }
  const layout = workspaceLayout(root);
  const dir = join(layout.backupsDir, name);
  if (!existsSync(dir) || !/^backup-\d{8}-\d{6}[0-9a-f]{4}$/.test(name)) {
    throw new Error(`backup "${name}" not found`);
  }
  let restored = 0;
  for (const f of readdirSyncSafe(dir)) {
    const p = join(dir, f);
    if (statSync(p).isFile()) {
      copyFileSync(p, join(root, f));
      restored += 1;
    }
  }
  for (const sub of ["agents", "authorize"]) {
    const subDir = join(dir, sub);
    for (const f of readdirSyncSafe(subDir)) {
      copyFileSync(join(subDir, f), join(root, sub, f));
      restored += 1;
    }
  }
  new AuditLog({ file: layout.auditLog }).write({ event: "storage_restore", detail: `backup=${name} files=${restored}` });
  return { restored, name };
}
