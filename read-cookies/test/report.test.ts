import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AuditLog } from "../src/audit.ts";
import { buildReport, renderMarkdown, renderHtml, escapeHtml, hourlyTimeline } from "../src/report.ts";
import type { AuditEvent } from "../src/audit.ts";

function auditLog(): { log: AuditLog; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "rc-report-"));
  return { log: new AuditLog({ file: join(dir, "audit.log"), enabled: true, maxBytes: 50 << 20 }), dir };
}

function writeEvents(log: AuditLog, specs: Partial<AuditEvent>[]): void {
  for (const s of specs) log.write({ event: "request", ...s });
}

/** Seed the JSONL directly: report aggregation over controlled timestamps
 * (AuditLog.write always stamps `now`, which would tie all records). */
function seedEvents(dir: string, specs: Partial<AuditEvent>[]): void {
  const body = specs.map((s) => JSON.stringify({ event: "request", ...s })).join("\n") + "\n";
  writeFileSync(join(dir, "audit.log"), body, { mode: 0o600 });
}

const T = (h: number, m: number) => new Date(Date.UTC(2026, 8, 17, h, m)).toISOString();

test("report: totals, status classes, top hosts and token usage aggregate correctly", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-report-"));
  try {
    seedEvents(dir, [
      { host: "api.github.com", method: "GET", status: 200, cookieCount: 3, redactions: 1, ts: T(10, 0) },
      { host: "api.github.com", method: "POST", status: 201, cookieCount: 3, ts: T(10, 5) },
      { host: "hooks.slack.com", method: "GET", status: 200, cookieCount: 1, tokenName: "ci", ts: T(10, 10) },
      { host: "api.github.com", method: "GET", status: 502, detail: "upstream refused", ts: T(10, 15) },
      { event: "check", host: "github.com", status: 200, ts: T(10, 20) },
    ]);
    const log = new AuditLog({ file: join(dir, "audit.log"), enabled: true });
    const report = buildReport(log, {});
    assert.equal(report.totals.events, 5);
    assert.equal(report.totals.cookiesInjected, 7);
    assert.equal(report.totals.redactions, 1);
    assert.equal(report.totals.byStatusClass["2xx"], 4);
    assert.equal(report.totals.byStatusClass["5xx"], 1);
    assert.equal(report.topHosts[0]?.key, "api.github.com");
    assert.equal(report.topHosts[0]?.count, 3);
    assert.deepEqual(report.tokenUsage, [{ key: "ci", count: 1 }], "only scoped-token calls count as token usage");
    assert.equal(report.errors.length, 1);
    assert.equal(report.errors[0]?.status, 502);
    assert.equal(report.scrubDisabled.length, 0);
    assert.equal(report.window.from, T(10, 0));
    assert.equal(report.window.to, T(10, 20));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("report: scrub-disabled requests are surfaced as findings", () => {
  const { log, dir } = auditLog();
  try {
    writeEvents(log, [
      { host: "debug.example.com", path: "/echo", status: 200 },
      { host: "debug.example.com", path: "/echo", status: 200, detail: "scrub=off at caller request" },
    ]);
    const report = buildReport(log, { host: "debug.example.com" });
    assert.equal(report.scrubDisabled.length, 1);
    assert.equal(report.scrubDisabled[0]?.detail, "scrub=off at caller request");
    assert.equal(report.filter.host, "debug.example.com", "filter echoed for reproducibility");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("report: hourly timeline buckets span the event window with counts", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-report-"));
  try {
    seedEvents(dir, [
      { host: "a.com", ts: T(10, 5) },
      { host: "a.com", ts: T(10, 30) },
      { host: "b.com", ts: T(12, 0) },
    ]);
    const log = new AuditLog({ file: join(dir, "audit.log"), enabled: true });
    const report = buildReport(log, {});
    assert.equal(report.timeline.length, 3, "10:00 → 12:00 spans three hour buckets");
    assert.deepEqual(report.timeline.map((b) => b.count), [2, 0, 1]);
    assert.equal(report.timeline[0]?.start, T(10, 0));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("report: hourlyTimeline degrades resolution beyond 72 buckets", () => {
  const start = Date.UTC(2026, 0, 1);
  const events: AuditEvent[] = [{ event: "request", ts: new Date(start).toISOString() }, { event: "request", ts: new Date(start + 14 * 24 * 3_600_000).toISOString() }];
  const filter = { since: new Date(start).toISOString(), until: new Date(start + 14 * 24 * 3_600_000).toISOString() };
  const buckets = hourlyTimeline(events, filter);
  assert.ok(buckets.length <= 72, `got ${buckets.length} buckets`);
  assert.equal(buckets[0]?.count, 1);
  assert.equal(buckets[buckets.length - 1]?.count, 1);
  // empty input -> empty timeline, never throw
  assert.deepEqual(hourlyTimeline([]), []);
});

test("report: markdown render is deterministic, escapes nothing away and marks privacy note", () => {
  const { log, dir } = auditLog();
  try {
    writeEvents(log, [
      { host: "a.com", status: 200, redactions: 2, ts: T(9, 0) },
      { host: "a.com", status: 200, detail: "scrub=off", ts: T(9, 10) },
    ]);
    const report = buildReport(log, {});
    const md1 = renderMarkdown(report);
    const md2 = renderMarkdown(report);
    assert.equal(md1, md2, "same input, same output");
    assert.ok(md1.includes("no cookie names or values"));
    assert.ok(md1.includes("⚠ Scrub-disabled requests"));
    assert.ok(md1.includes("| a.com | 2 |"));
    assert.ok(md1.includes("credential redactions | 2"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("report: html render escapes hostile strings in every echoed field", () => {
  assert.equal(escapeHtml(`<script>alert("x&y")</script>`), "&lt;script&gt;alert(&quot;x&amp;y&quot;)&lt;/script&gt;");
  const { log, dir } = auditLog();
  try {
    writeEvents(log, [
      { host: "evil.com", path: "/<script>alert(1)</script>", status: 502, detail: "<img src=x onerror=alert(2)>", ts: T(9, 0) },
    ]);
    const report = buildReport(log, {});
    const html = renderHtml(report);
    assert.ok(!html.includes("<script>alert(1)</script>"), "path is escaped");
    assert.ok(!html.includes("<img src=x onerror=alert(2)>"), "detail is escaped");
    assert.ok(html.includes("&lt;script&gt;"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("report: empty audit yields an honest empty report, not an error", () => {
  const { log, dir } = auditLog();
  try {
    const report = buildReport(log, { since: "2026-01-01T00:00:00Z" });
    assert.equal(report.totals.events, 0);
    assert.deepEqual(report.timeline, []);
    assert.equal(report.window.from, null);
    const md = renderMarkdown(report);
    assert.ok(md.includes("0 events"));
    const html = renderHtml(report);
    assert.ok(html.includes("read-cookies audit report"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
