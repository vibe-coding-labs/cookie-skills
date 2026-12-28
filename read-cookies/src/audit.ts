/**
 * Append-only structured audit log (JSONL) for every credential-touching
 * operation. Privacy rules baked in:
 *   - never log cookie names/values, bearer tokens (only a 12-hex fingerprint),
 *     URL query strings, or request/response bodies;
 *   - host + path are logged, query is stripped;
 *   - rotation: when the file exceeds auditMaxBytes it is renamed to .1
 *     (previous .1 is overwritten) — bounded disk usage, no silent growth.
 *
 * Tamper evidence: every hashed record carries `prev` (the previous hashed
 * record's `hash`) and `hash` = sha256(prev + "\n" + canonical record JSON).
 * `verify()` walks the whole history (rotated + current) and pinpoints the
 * first modified/deleted-out-of-chain record. Records written by older
 * versions (no hash) are reported as `legacy` and tolerated as genesis.
 */
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

export interface AuditEvent {
  /** ISO timestamp; stamped by write() when absent */
  ts?: string;
  event: string;
  url?: string;
  /** first 12 hex of sha256(token) — correlates calls without storing secrets */
  tokenFp?: string;
  /** policy-scoped token name when the caller used one */
  tokenName?: string | null;
  host?: string;
  path?: string;
  method?: string;
  status?: number;
  cookieCount?: number;
  setCookieCount?: number;
  /** injected-credential occurrences scrubbed from the response before return */
  redactions?: number;
  elapsedMs?: number;
  detail?: string;
  /** correlation id stamped by the daemon for the in-flight request */
  reqId?: string;
  /** hash of the previous hashed record (tamper-evidence chain) */
  prev?: string;
  /** sha256(prev + "\n" + record JSON without prev/hash) */
  hash?: string;
}

export interface AuditOptions {
  file?: string;
  /** rotate when the file exceeds this size (default 5 MiB) */
  maxBytes?: number;
  /** disabled in tests or when the user opts out via policy */
  enabled?: boolean;
}

export interface AuditFilter {
  event?: string;
  /** exact hostname match (as stored, query-free) */
  host?: string;
  /** exact scoped-token name match */
  tokenName?: string;
  /** only records at or after this ISO timestamp */
  since?: string;
  /** only records at or before this ISO timestamp */
  until?: string;
  /** case-insensitive HTTP method match */
  method?: string;
  /** status class like "2xx" / "4xx" */
  statusClass?: string;
  /** status >= statusMin */
  statusMin?: number;
  /** status <= statusMax */
  statusMax?: number;
  /** redactions >= redactionsMin (0 matches records without the field) */
  redactionsMin?: number;
  /** case-insensitive substring match on the detail field */
  detailContains?: string;
  /** return at most this many records (most recent last) */
  limit?: number;
}

export interface ChainSummary {
  /** hash of the first hashed record ("" when no record is hashed yet) */
  head: string;
  /** hash of the last hashed record */
  tail: string;
  /** number of hashed records (legacy pre-versioning records excluded) */
  count: number;
  /** records without a hash (written by older versions) */
  legacy: number;
}

export interface ChainVerdict {
  ok: boolean;
  /** total records walked (including legacy ones) */
  checked: number;
  /** records without a hash (written by older versions) */
  legacy: number;
  /** when ok=false: line number (1-based) of the first broken link */
  firstBrokenLine?: number;
  reason?: string;
}

import { workspaceLayout } from "./workspace.ts";
import { toCsv } from "./csv.ts";
export const DEFAULT_AUDIT_FILE = workspaceLayout().auditLog;
const DEFAULT_MAX_BYTES = 5 << 20;

/** Strip query/hash from a URL string; never throws on malformed input. */
export function sanitizeUrl(url: string): { host?: string; path?: string } {
  try {
    const u = new URL(url);
    return { host: u.hostname, path: u.pathname };
  } catch {
    return {};
  }
}

/** The exact bytes hashed for a record: prev + "\n" + record JSON without prev/hash. */
function recordDigest(prev: string, record: Record<string, unknown>): string {
  const canonical = { ...record };
  delete canonical.prev;
  delete canonical.hash;
  return createHash("sha256").update(`${prev}\n${JSON.stringify(canonical)}`, "utf8").digest("hex");
}

/** Parse one JSONL line; corrupt lines become marker records, never thrown. */
function parseLine(line: string): AuditEvent {
  try {
    return JSON.parse(line) as AuditEvent;
  } catch {
    return { ts: "", event: "corrupt", detail: line.slice(0, 80) };
  }
}

export class AuditLog {
  private readonly file: string;
  private readonly maxBytes: number;
  readonly enabled: boolean;

  constructor(options: AuditOptions = {}) {
    this.file = options.file ?? DEFAULT_AUDIT_FILE;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.enabled = options.enabled ?? process.env.READ_COOKIES_DISABLE_AUDIT !== "1";
  }

  /** All lines across rotated + current files, oldest first. */
  private allLines(): string[] {
    const rotated = `${this.file}.1`;
    const lines: string[] = [];
    for (const f of [rotated, this.file]) {
      if (existsSync(f)) {
        lines.push(...readFileSync(f, "utf8").split("\n").filter((l) => l.trim() !== ""));
      }
    }
    return lines;
  }

  /**
   * Hash of the last hashed record on disk (current file first, then the
   * rotated one). Reads only the tail of each file; a partial trailing line
   * parses as "corrupt" and is skipped by the hash filter. Empty string means
   * "no chain yet — this record starts one".
   */
  private lastHashFromDisk(): string {
    const files = [this.file, `${this.file}.1`];
    for (const f of files) {
      try {
        if (!existsSync(f)) continue;
        const size = statSync(f).size;
        if (size === 0) continue;
        const len = Math.min(size, 8192);
        const buf = Buffer.alloc(len);
        const fd = openSync(f, "r");
        try {
          readSync(fd, buf, 0, len, size - len);
        } finally {
          closeSync(fd);
        }
        const lines = buf.toString("utf8").split("\n").filter((l) => l.trim() !== "");
        for (let i = lines.length - 1; i >= 0; i--) {
          const parsed = parseLine(lines[i] ?? "");
          if (typeof parsed.hash === "string" && parsed.hash !== "") return parsed.hash;
        }
      } catch {
        // unreadable tail — treat as no chain; auditing never breaks the caller
      }
    }
    return "";
  }

  write(event: AuditEvent): void {
    if (!this.enabled) return;
    try {
      if (existsSync(this.file) && statSync(this.file).size > this.maxBytes) {
        const rotated = `${this.file}.1`;
        if (existsSync(rotated)) unlinkSync(rotated);
        renameSync(this.file, rotated);
      }
      const record: AuditEvent = { ts: new Date().toISOString(), event: event.event };
      // Privacy invariant enforced here (defense in depth): callers may pass a
      // raw `url`, but only host + path (query stripped) may reach the disk.
      for (const [k, v] of Object.entries(event)) {
        if (k === "ts" || k === "event" || k === "url" || k === "prev" || k === "hash" || v === undefined) continue;
        (record as unknown as Record<string, unknown>)[k] = v;
      }
      if (event.url !== undefined) {
        const { host, path } = sanitizeUrl(event.url);
        record.host = host;
        record.path = path;
      }
      // Seed from the chain tail on EVERY write: several processes (daemon,
      // one-shot CLI runs) may append to the same log, and a cached head would
      // fork the chain on the first interleaved write.
      const prev = this.lastHashFromDisk();
      (record as unknown as Record<string, unknown>).prev = prev;
      const hash = recordDigest(prev, record as unknown as Record<string, unknown>);
      (record as unknown as Record<string, unknown>).hash = hash;
      appendFileSync(this.file, JSON.stringify(record) + "\n", { mode: 0o600 });
    } catch {
      // auditing must never break the operation it audits
    }
  }

  /** Filtered view of the history, oldest first. All conditions AND-combine. */
  query(filter: AuditFilter = {}): AuditEvent[] {
    const sinceMs = filter.since !== undefined ? Date.parse(filter.since) : NaN;
    const untilMs = filter.until !== undefined ? Date.parse(filter.until) : NaN;
    const method = filter.method?.toLowerCase();
    let events = this.allLines().map(parseLine);
    if (filter.event !== undefined) events = events.filter((e) => e.event === filter.event);
    if (filter.host !== undefined) events = events.filter((e) => e.host === filter.host);
    if (filter.tokenName !== undefined) events = events.filter((e) => e.tokenName === filter.tokenName);
    if (!Number.isNaN(sinceMs)) events = events.filter((e) => e.ts !== undefined && Date.parse(e.ts) >= sinceMs);
    if (!Number.isNaN(untilMs)) events = events.filter((e) => e.ts !== undefined && Date.parse(e.ts) <= untilMs);
    if (method !== undefined) events = events.filter((e) => (e.method ?? "").toLowerCase() === method);
    if (filter.statusClass !== undefined) {
      const cls = filter.statusClass;
      events = events.filter((e) => e.status !== undefined && `${Math.floor(e.status / 100)}xx` === cls.toLowerCase());
    }
    const statusMin = filter.statusMin;
    const statusMax = filter.statusMax;
    const redactionsMin = filter.redactionsMin;
    if (statusMin !== undefined) events = events.filter((e) => e.status !== undefined && e.status >= statusMin);
    if (statusMax !== undefined) events = events.filter((e) => e.status !== undefined && e.status <= statusMax);
    if (redactionsMin !== undefined) events = events.filter((e) => (e.redactions ?? 0) >= redactionsMin);
    if (filter.detailContains !== undefined) {
      const needle = filter.detailContains.toLowerCase();
      events = events.filter((e) => (e.detail ?? "").toLowerCase().includes(needle));
    }
    return typeof filter.limit === "number" ? events.slice(-filter.limit) : events;
  }

  /**
   * Aggregate counts grouped by a top-level field, plus totals. Used by
   * `audit query --group-by <field>` for quick "what happened" summaries.
   */
  groupBy(field: "event" | "host" | "tokenName" | "method" | "status", filter: AuditFilter = {}): { groups: Record<string, number>; total: number } {
    const groups: Record<string, number> = {};
    let total = 0;
    for (const e of this.query(filter)) {
      const raw = (e as unknown as Record<string, unknown>)[field];
      const key = raw === undefined || raw === null || raw === "" ? "(none)" : String(raw);
      groups[key] = (groups[key] ?? 0) + 1;
      total += 1;
    }
    return { groups, total };
  }

  /** Tip facts a chain anchor signs: first/last hash plus hashed count. */
  summary(): ChainSummary {
    const lines = this.allLines();
    let head = "";
    let tail = "";
    let count = 0;
    let legacy = 0;
    for (const line of lines) {
      const parsed = parseLine(line);
      if (typeof parsed.hash !== "string" || parsed.hash === "") {
        if (parsed.event !== "corrupt") legacy += 1;
        continue;
      }
      if (count === 0) head = parsed.hash;
      tail = parsed.hash;
      count += 1;
    }
    return { head, tail, count, legacy };
  }

  /**
   * Hash at 1-based position `position` among hashed records ("" when the log
   * holds fewer hashed records). Used by the anchor to prove the signed prefix
   * is still intact even after later appends.
   */
  hashAt(position: number): string {
    if (position <= 0) return "";
    let seen = 0;
    for (const line of this.allLines()) {
      const parsed = parseLine(line);
      if (typeof parsed.hash !== "string" || parsed.hash === "") continue;
      seen += 1;
      if (seen === position) return parsed.hash;
    }
    return "";
  }

  read(limit = 100): AuditEvent[] {
    return this.allLines().slice(-limit).map(parseLine);
  }

  /** Every parsed event, oldest first — used by the DuckDB sync layer. */
  all(): AuditEvent[] {
    return this.allLines().map(parseLine);
  }

  /**
   * Walk the full hash chain (oldest → newest) and report the first link that
   * does not verify — i.e. any record modified, or removed without rewriting
   * everything after it. Legacy (hash-less) records are tolerated as genesis:
   * the chain simply starts at the first hashed record.
   */
  verify(): ChainVerdict {
    const lines = this.allLines();
    let expectedPrev: string | null = null;
    let checked = 0;
    let legacy = 0;
    for (let i = 0; i < lines.length; i++) {
      const parsed = parseLine(lines[i] ?? "");
      checked += 1;
      if (typeof parsed.hash !== "string" || parsed.hash === "") {
        if (parsed.event !== "corrupt") legacy += 1;
        continue; // legacy or corrupt: nothing to verify against
      }
      const startsNewSegment = (parsed.prev ?? "") === "";
      if (!startsNewSegment && expectedPrev !== null && parsed.prev !== expectedPrev) {
        return {
          ok: false,
          checked,
          legacy,
          firstBrokenLine: i + 1,
          reason: `record ${i + 1}: prev=${parsed.prev || "(none)"} but expected ${expectedPrev} — records were modified, inserted, or removed`,
        };
      }
      const actual = recordDigest(parsed.prev ?? "", parsed as unknown as Record<string, unknown>);
      if (actual !== parsed.hash) {
        return {
          ok: false,
          checked,
          legacy,
          firstBrokenLine: i + 1,
          reason: `record ${i + 1}: content hash mismatch — the record was modified after being written`,
        };
      }
      expectedPrev = parsed.hash;
    }
    return { ok: true, checked, legacy };
  }

  clear(): void {
    if (existsSync(this.file)) unlinkSync(this.file);
    const rotated = `${this.file}.1`;
    if (existsSync(rotated)) unlinkSync(rotated);
  }
}

/** Convenience for request-shaped events. */
export function auditRequest(
  log: AuditLog,
  data: { tokenFp: string; tokenName?: string | null; url: string; method: string; status: number; cookieCount: number; setCookieCount: number; elapsedMs: number; redactions?: number; detail?: string; event?: string; reqId?: string },
): void {
  log.write({
    event: data.event ?? "request",
    tokenFp: data.tokenFp,
    tokenName: data.tokenName ?? null,
    url: data.url, // write() sanitizes to host + path (query stripped)
    method: data.method,
    status: data.status,
    cookieCount: data.cookieCount,
    setCookieCount: data.setCookieCount,
    redactions: data.redactions,
    detail: data.detail,
    reqId: data.reqId,
    elapsedMs: data.elapsedMs,
  });
}


// ---------- export & query-construction surface (moved here from cli.ts) ----------

export const AUDIT_CSV_COLUMNS = ["ts", "event", "host", "path", "method", "status", "cookieCount", "setCookieCount", "redactions", "tokenName", "reqId", "detail"] as const;

/** RFC 4180 CSV of sanitized audit fields only. */
export function auditEventsToCsv(events: AuditEvent[]): string {
  const rows = events.map((e) => {
    const rec = e as unknown as Record<string, unknown>;
    return AUDIT_CSV_COLUMNS.map((c) => (rec[c] === undefined || rec[c] === null ? "" : String(rec[c])));
  });
  return toCsv([AUDIT_CSV_COLUMNS, ...rows]);
}

export interface AuditQueryOptions {
  event?: string;
  host?: string;
  tokenName?: string;
  /** ISO timestamp or an already-resolved one; relative "24h" forms are the CLI adapter's job */
  since?: string;
  until?: string;
  method?: string;
  /** "4xx" status class or a numeric status code */
  status?: string;
  redactionsMin?: number;
  detail?: string;
  limit?: number;
}

/**
 * Build an AuditFilter from language-neutral query options — the shared
 * shape used by the CLI, the HTTP API and tooling. Status accepts either a
 * class ("4xx") or an exact code; both bounds are set for exact codes.
 */
export function auditFilterFromOptions(o: AuditQueryOptions): AuditFilter {
  const filter: AuditFilter = {
    event: o.event,
    host: o.host,
    tokenName: o.tokenName,
    since: o.since,
    until: o.until,
    method: o.method,
    detailContains: o.detail,
    limit: o.limit,
  };
  if (o.status !== undefined && o.status !== "") {
    const cls = /^(\d)xx$/i.exec(o.status);
    if (cls !== null && cls[1] !== undefined) {
      filter.statusClass = cls[1] + "xx";
    } else {
      const n = Number(o.status);
      if (!Number.isInteger(n)) throw new Error('status expects "4xx" or a numeric status');
      filter.statusMin = n;
      filter.statusMax = n;
    }
  }
  if (o.redactionsMin !== undefined) filter.redactionsMin = o.redactionsMin;
  return filter;
}
