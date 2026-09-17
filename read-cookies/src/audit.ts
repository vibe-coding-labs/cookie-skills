/**
 * Append-only structured audit log (JSONL) for every credential-touching
 * operation. Privacy rules baked in:
 *   - never log cookie names/values, bearer tokens (only a 12-hex fingerprint),
 *     URL query strings, or request/response bodies;
 *   - host + path are logged, query is stripped;
 *   - rotation: when the file exceeds auditMaxBytes it is renamed to .1
 *     (previous .1 is overwritten) — bounded disk usage, no silent growth.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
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
}

export interface AuditOptions {
  file?: string;
  /** rotate when the file exceeds this size (default 5 MiB) */
  maxBytes?: number;
  /** disabled in tests or when the user opts out via policy */
  enabled?: boolean;
}

export const DEFAULT_AUDIT_FILE = join(
  process.env.READ_COOKIES_HOME ?? `${process.env.HOME}/.read-cookies`,
  "audit.log",
);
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

export class AuditLog {
  private readonly file: string;
  private readonly maxBytes: number;
  readonly enabled: boolean;

  constructor(options: AuditOptions = {}) {
    this.file = options.file ?? DEFAULT_AUDIT_FILE;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.enabled = options.enabled ?? process.env.READ_COOKIES_DISABLE_AUDIT !== "1";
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
        if (k === "ts" || k === "event" || k === "url" || v === undefined) continue;
        (record as unknown as Record<string, unknown>)[k] = v;
      }
      if (event.url !== undefined) {
        const { host, path } = sanitizeUrl(event.url);
        record.host = host;
        record.path = path;
      }
      appendFileSync(this.file, JSON.stringify(record) + "\n", { mode: 0o600 });
    } catch {
      // auditing must never break the operation it audits
    }
  }

  read(limit = 100): AuditEvent[] {
    // Read rotated + current so the audit view covers full history.
    const rotated = `${this.file}.1`;
    const lines: string[] = [];
    for (const f of [rotated, this.file]) {
      if (existsSync(f)) {
        lines.push(...readFileSync(f, "utf8").split("\n").filter((l) => l.trim() !== ""));
      }
    }
    const tail = lines.slice(-limit);
    return tail.map((l) => {
      try {
        return JSON.parse(l) as AuditEvent;
      } catch {
        return { ts: "", event: "corrupt", detail: l.slice(0, 80) };
      }
    });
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
  data: { tokenFp: string; tokenName?: string | null; url: string; method: string; status: number; cookieCount: number; setCookieCount: number; elapsedMs: number; redactions?: number; detail?: string; event?: string },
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
    elapsedMs: data.elapsedMs,
  });
}
