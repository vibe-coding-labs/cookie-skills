/**
 * SQLite access helper. Browsers keep their cookie DBs open (and lock them),
 * so we copy the DB file plus its WAL/SHM sidecars to a temp directory and
 * open the copy — the same trick HackBrowserData plays. Opening the temp copy
 * read-write lets SQLite replay the WAL freely; the original stays untouched.
 */
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export function withSqliteCopy<T>(dbPath: string, fn: (db: DatabaseSync) => T): T {
  const tmp = mkdtempSync(join(tmpdir(), "read-cookies-"));
  const copy = join(tmp, "cookies.sqlite");
  try {
    copyFileSync(dbPath, copy);
    const wal = `${dbPath}-wal`;
    const shm = `${dbPath}-shm`;
    if (existsSync(wal)) copyFileSync(wal, `${copy}-wal`);
    if (existsSync(shm)) copyFileSync(shm, `${copy}-shm`);
    const db = new DatabaseSync(copy);
    try {
      return fn(db);
    } finally {
      db.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function tableExists(db: DatabaseSync, table: string): boolean {
  const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  return row !== undefined;
}

/**
 * Column names of a table via PRAGMA table_info. Browser schema versions drift
 * (Firefox added/renamed columns over the years); readers select only the
 * columns that actually exist instead of failing the whole profile.
 */
export function pragmaTableColumns(db: DatabaseSync, table: string): string[] {
  try {
    const rows = db.prepare(`PRAGMA table_info(${JSON.stringify(table).slice(1, -1)})`).all() as { name?: unknown }[];
    return rows.map((r) => (typeof r.name === "string" ? r.name : "")).filter((n) => n !== "");
  } catch {
    return [];
  }
}

/**
 * prepare() with big integers enabled: Chromium cookie timestamps (~1.3e16 µs)
 * exceed Number.MAX_SAFE_INTEGER, and node:sqlite throws on such columns by
 * default. Callers convert bigint values in their mappers.
 */
export function prepareBigInt(db: DatabaseSync, sql: string) {
  const stmt = db.prepare(sql);
  stmt.setReadBigInts(true);
  return stmt;
}

/** Coerce a SQLite value (number | bigint | string | Uint8Array | null) as needed. */
export function asNumber(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isNaN(n) ? null : n;
  }
  return null;
}

export function asInt(v: unknown): number {
  const n = asNumber(v);
  return n === null ? 0 : n;
}

export function asString(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "bigint") return v.toString();
  return "";
}

export function asBuffer(v: unknown): Buffer {
  if (v instanceof Uint8Array) return Buffer.from(v);
  return Buffer.alloc(0);
}
