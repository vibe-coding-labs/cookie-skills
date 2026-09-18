/**
 * DuckDB analytics copy of the audit trail.
 *
 * The JSONL audit log stays the source of truth (append-only, hash-chained,
 * works everywhere, zero dependencies). This module mirrors that trail into
 * a DuckDB database inside the workspace (`audit.duckdb`) so operators can
 * run real analytical queries — GROUP BY over hosts/statuses/events — over
 * years of history without loading JSON into memory.
 *
 * Dependency posture: @duckdb/node-api is an OPTIONAL dependency. Everything
 * degrades gracefully when it is absent — `isDuckDbAvailable()` reports it,
 * `audit sync` explains how to install it, and the JSONL trail keeps working.
 */

import { existsSync } from "node:fs";
import type { AuditEvent, AuditFilter } from "./audit.ts";
import type { DuckDBValue } from "@duckdb/node-api";

type DuckDbModule = typeof import("@duckdb/node-api");

let driverCache: Promise<boolean> | null = null;

/** True when the optional @duckdb/node-api driver is installed and loadable. */
export function isDuckDbAvailable(): Promise<boolean> {
  if (driverCache === null) {
    driverCache = import("@duckdb/node-api").then(() => true).catch(() => false);
  }
  return driverCache;
}

function bigintToNumber<T>(value: T): unknown {
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map((v) => bigintToNumber(v));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = bigintToNumber(v);
    }
    return out;
  }
  return value;
}

export interface DuckSyncResult {
  inserted: number;
  skipped: number;
  total: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS audit_events (
  hash VARCHAR PRIMARY KEY,
  prev VARCHAR,
  ts VARCHAR,
  event VARCHAR,
  host VARCHAR,
  path VARCHAR,
  method VARCHAR,
  status INTEGER,
  cookie_count INTEGER,
  set_cookie_count INTEGER,
  redactions INTEGER,
  token_name VARCHAR,
  token_fp VARCHAR,
  req_id VARCHAR,
  detail VARCHAR
);
`;

export class DuckAuditStore {
  private readonly mod: DuckDbModule;
  private readonly db: import("@duckdb/node-api").DuckDBInstance;
  private readonly conn: import("@duckdb/node-api").DuckDBConnection;

  private constructor(mod: DuckDbModule, db: import("@duckdb/node-api").DuckDBInstance, conn: import("@duckdb/node-api").DuckDBConnection) {
    this.mod = mod;
    this.db = db;
    this.conn = conn;
  }

  /** Open (creating if needed) a DuckDB audit database at `file`. */
  static async open(file: string): Promise<DuckAuditStore> {
    const mod = await import("@duckdb/node-api");
    const db = await mod.DuckDBInstance.create(file);
    const conn = await db.connect();
    await conn.run(SCHEMA);
    return new DuckAuditStore(mod, db, conn);
  }

  /**
   * Mirror JSONL events into DuckDB. Idempotent: the hash chain value is the
   * primary key, so re-syncing the same trail inserts nothing. Events without
   * a hash (legacy or corrupt lines) are skipped — they carry no integrity
   * guarantee and would be untrustworthy analytics input.
   */
  async sync(events: AuditEvent[]): Promise<DuckSyncResult> {
    let inserted = 0;
    let skipped = 0;
    for (const e of events) {
      if (typeof e.hash !== "string" || e.hash === "") {
        skipped += 1;
        continue;
      }
      const params: DuckDBValue[] = [
        e.hash, e.prev ?? null, e.ts ?? null, e.event, e.host ?? null, e.path ?? null,
        e.method ?? null, e.status ?? null, e.cookieCount ?? null, e.setCookieCount ?? null,
        e.redactions ?? null, e.tokenName ?? null, e.tokenFp ?? null, e.reqId ?? null, e.detail ?? null,
      ];
      await this.conn.run(
        `INSERT OR IGNORE INTO audit_events
         (hash, prev, ts, event, host, path, method, status, cookie_count, set_cookie_count, redactions, token_name, token_fp, req_id, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params,
      );
      inserted += 1;
    }
    return { inserted, skipped, total: events.length };
  }

  /**
   * Row count actually stored. `inserted` from sync() counts attempts
   * (INSERT OR IGNORE may no-op); this is the truth about the database.
   */
  async count(): Promise<number> {
    const r = await this.conn.runAndReadAll("SELECT COUNT(*) AS n FROM audit_events");
    const row = r.getRowObjectsJS()[0] as { n: bigint | number } | undefined;
    return Number(row?.n ?? 0);
  }

  /**
   * SQL GROUP BY over the mirrored trail. Filter supports the same fields as
   * AuditFilter (since/until ISO strings compare correctly as ISO VARCHAR).
   */
  async aggregate(by: "event" | "host" | "method" | "status", filter: AuditFilter = {}): Promise<Array<{ key: string; count: number }>> {
    const col = by === "status" ? "status" : by;
    const where: string[] = [];
    const params: DuckDBValue[] = [];
    if (filter.since !== undefined) { where.push("ts >= ?"); params.push(filter.since); }
    if (filter.until !== undefined) { where.push("ts <= ?"); params.push(filter.until); }
    if (filter.event !== undefined) { where.push("event = ?"); params.push(filter.event); }
    if (filter.host !== undefined) { where.push("host = ?"); params.push(filter.host); }
    const sql = `SELECT ${col} AS key, COUNT(*) AS n FROM audit_events
                 ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
                 GROUP BY key ORDER BY n DESC, key ASC`;
    const r = await this.conn.runAndReadAll(sql, params);
    return (r.getRowObjectsJS() as Array<{ key: unknown; n: bigint | number }>)
      .filter((row): row is { key: string | number; n: bigint | number } => row.key !== null)
      .map((row) => ({ key: String(row.key), count: Number(row.n) }));
  }

  /** Raw analytical query — numbers are JSON-safe (BigInt converted). */
  async query(sql: string): Promise<Array<Record<string, unknown>>> {
    if (!/^\s*(SELECT|WITH)/i.test(sql)) {
      throw new Error("only SELECT/WITH queries are allowed on the audit database");
    }
    const r = await this.conn.runAndReadAll(sql);
    return r.getRowObjectsJS().map((row) => bigintToNumber(row) as Record<string, unknown>);
  }

  /** Checkpoint and close; the file stays in the workspace. */
  closeSync(): void {
    this.conn.closeSync();
  }
}

/** True when the workspace already has a synced DuckDB file. */
export function duckdbFileExists(file: string): boolean {
  return existsSync(file);
}
