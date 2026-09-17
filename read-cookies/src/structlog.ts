/**
 * Structured logging for the daemon. Two formats:
 *   - "text" (default): the historical human-readable single line on stderr;
 *   - "json": one JSON object per line with ts/level/event + fields, for
 *     shipping into a log pipeline.
 *
 * Selection: READ_COOKIES_LOG_FORMAT=json (anything else = text).
 * Privacy: callers must not pass cookie values, tokens or URLs with query
 * strings here — the helpers accept only the sanitized fields they define.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogFields {
  [key: string]: string | number | boolean | null | undefined;
}

export interface Logger {
  log(level: LogLevel, event: string, fields?: LogFields): void;
}

export function logFormat(): "text" | "json" {
  return process.env.READ_COOKIES_LOG_FORMAT === "json" ? "json" : "text";
}

/** Emit one structured line to stderr. Never throws — logging must not break the caller. */
export function writeLog(logger: Logger, level: LogLevel, event: string, fields: LogFields = {}): void {
  try {
    logger.log(level, event, fields);
  } catch {
    // swallow: logging failures must not take the daemon down
  }
}

/** Text renderer: "read-cookies serve: [req_00001] POST /v1/request -> 200 (12ms)" style. */
export function textLine(event: string, fields: LogFields): string {
  const parts = Object.entries(fields)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${String(v)}`);
  return parts.length > 0 ? `${event}: ${parts.join(" ")}` : event;
}

/** JSON renderer: stable key order (ts, level, event, then fields). */
export function jsonLine(level: LogLevel, event: string, fields: LogFields): string {
  const record: Record<string, unknown> = { ts: new Date().toISOString(), level, event };
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    record[k] = v;
  }
  return JSON.stringify(record);
}

/** The daemon's logger. Text format keeps the legacy single-line shape. */
export function createStderrLogger(format: "text" | "json" = logFormat()): Logger {
  return {
    log(level, event, fields = {}): void {
      if (format === "json") {
        process.stderr.write(jsonLine(level, event, fields) + "\n");
        return;
      }
      const prefix = level === "info" ? "read-cookies serve" : `read-cookies serve [${level}]`;
      const parts = Object.entries(fields)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}=${String(v)}`);
      process.stderr.write(`${prefix}: ${parts.length > 0 ? `${event} ${parts.join(" ")}` : event}\n`);
    },
  };
}
