/**
 * Audit report generator — turns a filtered audit history into an
 * operator-facing summary (Markdown / HTML / JSON).
 *
 * The report contains only what the audit log may legally contain: host
 * names, paths without query, status classes, token names, counts and
 * timestamps. No cookie names, no cookie values, no URLs with query
 * strings — the audit layer never stored them, so the report cannot leak
 * them. This module is presentation only; it never re-derives secrets.
 */

import { AuditLog, type AuditEvent, type AuditFilter } from "./audit.ts";

export interface ReportOptions {
  /** ISO timestamp stamped into the report header (default: now) */
  generatedAt?: string;
  /** top-N list size for hosts/tokens (default 10) */
  topN?: number;
}

export interface CountedItem {
  key: string;
  count: number;
}

export interface TimelineBucket {
  /** bucket start, truncated to the hour, ISO */
  start: string;
  count: number;
}

export interface AuditReport {
  generatedAt: string;
  /** the filter that selected these records (echoed for reproducibility) */
  filter: AuditFilter;
  totals: {
    events: number;
    byEvent: Record<string, number>;
    byStatusClass: Record<string, number>;
    /** sum of scrubbed credential occurrences across the selected window */
    redactions: number;
    /** sum of injected cookies (counts only, by design never names/values) */
    cookiesInjected: number;
  };
  topHosts: CountedItem[];
  tokenUsage: CountedItem[];
  /** first → last record timestamps in the selection */
  window: { from: string | null; to: string | null };
  timeline: TimelineBucket[];
  /** scrub-disabled requests — every one deserves a second look */
  scrubDisabled: AuditEvent[];
  /** 5xx responses, newest last — upstream failures worth investigating */
  errors: AuditEvent[];
}

export function buildReport(log: AuditLog, filter: AuditFilter = {}, options: ReportOptions = {}): AuditReport {
  const events = log.query(filter);
  const byEvent = tally(events, (e) => e.event ?? "(none)");
  const byStatusClass = tally(events, (e) => (e.status === undefined ? "(none)" : `${Math.floor(e.status / 100)}xx`));
  const topN = options.topN ?? 10;

  return {
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    filter: { ...filter },
    totals: {
      events: events.length,
      byEvent,
      byStatusClass,
      redactions: events.reduce((n, e) => n + (e.redactions ?? 0), 0),
      cookiesInjected: events.reduce((n, e) => n + (e.cookieCount ?? 0), 0),
    },
    topHosts: topItems(events, (e) => e.host ?? "(none)", topN),
    tokenUsage: topItems(events.filter((e) => e.tokenName !== undefined && e.tokenName !== null), (e) => e.tokenName ?? "(none)", topN),
    window: {
      from: events[0]?.ts ?? null,
      to: events[events.length - 1]?.ts ?? null,
    },
    timeline: hourlyTimeline(events),
    scrubDisabled: events.filter((e) => (e.detail ?? "").includes("scrub=off")),
    errors: events.filter((e) => e.status !== undefined && e.status >= 500),
  };
}

function tally(events: AuditEvent[], keyOf: (e: AuditEvent) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of events) {
    const k = keyOf(e);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

function topItems(events: AuditEvent[], keyOf: (e: AuditEvent) => string, n: number): CountedItem[] {
  const counts = tally(events, keyOf);
  return Object.entries(counts)
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, n);
}

/**
 * Hour-bucketed activity. Buckets span the union of [first event, last
 * event] and the filter's since/until when provided, capped at 72 buckets —
 * beyond that the resolution degrades to multi-hour blocks rather than
 * emitting an unbounded array.
 */
export function hourlyTimeline(events: AuditEvent[], filter: AuditFilter = {}): TimelineBucket[] {
  const times = events.map((e) => Date.parse(e.ts ?? "")).filter((t) => !Number.isNaN(t));
  if (times.length === 0) return [];

  const HOUR = 3_600_000;
  let from = Math.min(...times);
  let to = Math.max(...times);
  const since = filter.since !== undefined ? Date.parse(filter.since) : NaN;
  const until = filter.until !== undefined ? Date.parse(filter.until) : NaN;
  if (!Number.isNaN(since) && since < from) from = since;
  if (!Number.isNaN(until) && until > to) to = until;

  // truncate to the hour
  const start = Math.floor(from / HOUR) * HOUR;
  const end = Math.floor(to / HOUR) * HOUR;
  let stepMs = HOUR;
  let steps = Math.floor((end - start) / HOUR) + 1;
  if (steps > 72) {
    // degrade resolution: 6h buckets up to 18 days, then daily
    const days = Math.ceil((end - start) / (24 * HOUR));
    stepMs = days > 18 ? 24 * HOUR : 6 * HOUR;
    steps = Math.floor((end - start) / stepMs) + 1;
    if (steps > 72) steps = 72;
  }

  const buckets: TimelineBucket[] = Array.from({ length: steps }, (_, i) => ({
    start: new Date(start + i * stepMs).toISOString(),
    count: 0,
  }));
  for (const t of times) {
    const idx = Math.floor((t - start) / stepMs);
    const bucket = buckets[Math.min(idx, steps - 1)];
    if (bucket !== undefined) bucket.count += 1;
  }
  return buckets;
}

// ---------- renderers ----------

const REDACTED_NOTE = "_Generated from the audit log; contains no cookie names or values by construction._";

export function renderMarkdown(report: AuditReport): string {
  const lines: string[] = [];
  lines.push(`# read-cookies audit report`);
  lines.push("");
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push(`Window: ${report.window.from ?? "—"} → ${report.window.to ?? "—"} (${report.totals.events} events)`);
  lines.push(`Filter: \`${JSON.stringify(report.filter)}\``);
  lines.push("");
  lines.push(REDACTED_NOTE);
  lines.push("");

  lines.push("## Totals");
  lines.push("");
  lines.push("| metric | value |");
  lines.push("| --- | --- |");
  lines.push(`| events | ${report.totals.events} |`);
  lines.push(`| cookies injected (count only) | ${report.totals.cookiesInjected} |`);
  lines.push(`| credential redactions | ${report.totals.redactions} |`);
  lines.push(`| scrub-disabled requests | ${report.scrubDisabled.length} |`);
  lines.push(`| upstream errors (5xx) | ${report.errors.length} |`);
  lines.push("");

  lines.push("## Status classes");
  lines.push("");
  lines.push("| class | requests |");
  lines.push("| --- | --- |");
  for (const [cls, count] of sortedEntries(report.totals.byStatusClass)) lines.push(`| ${cls} | ${count} |`);
  lines.push("");

  lines.push("## Top hosts");
  lines.push("");
  if (report.topHosts.length === 0) lines.push("_none_");
  else {
    lines.push("| host | requests |");
    lines.push("| --- | --- |");
    for (const { key, count } of report.topHosts) lines.push(`| ${key} | ${count} |`);
  }
  lines.push("");

  lines.push("## Token usage");
  lines.push("");
  if (report.tokenUsage.length === 0) lines.push("_no scoped-token calls in this window_");
  else {
    lines.push("| token | requests |");
    lines.push("| --- | --- |");
    for (const { key, count } of report.tokenUsage) lines.push(`| ${key} | ${count} |`);
  }
  lines.push("");

  lines.push("## Timeline");
  lines.push("");
  if (report.timeline.length === 0) lines.push("_empty_");
  else {
    const max = Math.max(...report.timeline.map((b) => b.count), 1);
    lines.push("```");
    for (const b of report.timeline) {
      const bar = "#".repeat(Math.max(b.count === 0 ? 0 : 1, Math.round((b.count / max) * 40)));
      lines.push(`${b.start}  ${String(b.count).padStart(5)}  ${bar}`);
    }
    lines.push("```");
  }
  lines.push("");

  if (report.scrubDisabled.length > 0) {
    lines.push("## ⚠ Scrub-disabled requests");
    lines.push("");
    lines.push("Byte-faithful responses were explicitly requested (`scrubSecrets:false`). Each row below is an audited opt-out:");
    lines.push("");
    lines.push("| ts | host | path | reqId |");
    lines.push("| --- | --- | --- | --- |");
    for (const e of report.scrubDisabled) lines.push(`| ${e.ts ?? ""} | ${e.host ?? ""} | ${e.path ?? ""} | ${e.reqId ?? ""} |`);
    lines.push("");
  }

  if (report.errors.length > 0) {
    lines.push("## Upstream errors");
    lines.push("");
    lines.push("| ts | host | path | status | detail |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const e of report.errors) lines.push(`| ${e.ts ?? ""} | ${e.host ?? ""} | ${e.path ?? ""} | ${e.status ?? ""} | ${e.detail ?? ""} |`);
    lines.push("");
  }

  return lines.join("\n");
}

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
}

export function renderHtml(report: AuditReport): string {
  const esc = escapeHtml;
  const table = (headers: string[], rows: string[][]): string => {
    if (rows.length === 0) return "<p><em>none</em></p>";
    const head = headers.map((h) => `<th>${esc(h)}</th>`).join("");
    const body = rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("\n");
    return `<table><thead><tr>${head}</tr></thead><tbody>\n${body}\n</tbody></table>`;
  };

  const timelineRows = report.timeline
    .map((b) => `<tr><td>${esc(b.start)}</td><td>${b.count}</td></tr>`)
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>read-cookies audit report</title>
<style>
  body { font-family: -apple-system, system-ui, sans-serif; margin: 2rem auto; max-width: 60rem; color: #1a1a2e; }
  table { border-collapse: collapse; margin: 0.5rem 0 1.5rem; }
  th, td { border: 1px solid #d0d0dd; padding: 0.3rem 0.7rem; text-align: left; }
  th { background: #f0f0f8; }
  .warn { color: #8a3a00; font-weight: 600; }
  .note { color: #555; font-style: italic; }
</style>
</head>
<body>
<h1>read-cookies audit report</h1>
<p>Generated: ${esc(report.generatedAt)}<br>
Window: ${esc(report.window.from ?? "—")} → ${esc(report.window.to ?? "—")} (${report.totals.events} events)<br>
Filter: <code>${esc(JSON.stringify(report.filter))}</code></p>
<p class="note">Generated from the audit log; contains no cookie names or values by construction.</p>
<h2>Totals</h2>
${table(["metric", "value"], [
    ["events", String(report.totals.events)],
    ["cookies injected (count only)", String(report.totals.cookiesInjected)],
    ["credential redactions", String(report.totals.redactions)],
    ["scrub-disabled requests", String(report.scrubDisabled.length)],
    ["upstream errors (5xx)", String(report.errors.length)],
  ])}
<h2>Status classes</h2>
${table(["class", "requests"], sortedEntries(report.totals.byStatusClass).map(([k, v]) => [k, String(v)]))}
<h2>Top hosts</h2>
${table(["host", "requests"], report.topHosts.map((i) => [i.key, String(i.count)]))}
<h2>Token usage</h2>
${table(["token", "requests"], report.tokenUsage.map((i) => [i.key, String(i.count)]))}
<h2>Timeline</h2>
${table(["bucket start", "events"], report.timeline.map((b) => [b.start, String(b.count)]))}
${report.scrubDisabled.length > 0 ? `<h2 class="warn">⚠ Scrub-disabled requests</h2>\n${table(["ts", "host", "path", "reqId"], report.scrubDisabled.map((e) => [e.ts ?? "", e.host ?? "", e.path ?? "", e.reqId ?? ""]))}` : ""}
${report.errors.length > 0 ? `<h2>Upstream errors</h2>\n${table(["ts", "host", "path", "status", "detail"], report.errors.map((e) => [e.ts ?? "", e.host ?? "", e.path ?? "", String(e.status ?? ""), e.detail ?? ""]))}` : ""}
</body>
</html>
`;
}

function sortedEntries(record: Record<string, number>): [string, number][] {
  return Object.entries(record).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
