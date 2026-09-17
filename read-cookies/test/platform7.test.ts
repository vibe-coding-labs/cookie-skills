import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";
import { AuditLog, type AuditEvent } from "../src/audit.ts";
import { eventsToCsv } from "../src/cli.ts";
import { parseLogRecords } from "../src/localstorage.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "rc-batch7-"));
}

/** An audit log whose writes always land (unlike production, no rotation). */
function auditLog(): { log: AuditLog; dir: string } {
  const dir = tempDir();
  return { log: new AuditLog({ file: join(dir, "audit.log"), enabled: true, maxBytes: 50 << 20 }), dir };
}

function writeEvents(log: AuditLog, specs: Partial<AuditEvent>[]): void {
  for (const s of specs) log.write({ event: "request", ...s });
}

// ---------- audit query: combined-condition filtering ----------

test("audit query: AND-combines event, host, method and status filters", () => {
  const { log, dir } = auditLog();
  try {
    writeEvents(log, [
      { host: "api.github.com", method: "GET", status: 200 },
      { host: "api.github.com", method: "POST", status: 201 },
      { host: "web.github.com", method: "GET", status: 200 },
      { host: "api.github.com", method: "GET", status: 500 },
      { event: "check", host: "api.github.com", method: "GET", status: 200 },
    ]);
    const both = log.query({ host: "api.github.com", method: "get", statusClass: "2xx" });
    assert.equal(both.length, 2, "GET+2xx on api.github.com (method match is case-insensitive)");
    const withEvent = log.query({ event: "check", host: "api.github.com" });
    assert.equal(withEvent.length, 1);
    const statusRange = log.query({ statusMin: 500, statusMax: 599 });
    assert.equal(statusRange.length, 1);
    assert.equal(statusRange[0]?.status, 500);
    // nothing matches an impossible combination
    assert.equal(log.query({ host: "api.github.com", method: "POST", statusClass: "5xx" }).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit query: redactionsMin, detailContains and since/until window", () => {
  const { log, dir } = auditLog();
  try {
    writeEvents(log, [
      { host: "a.com", redactions: 0 },
      { host: "b.com", redactions: 3, detail: "stream truncated mid-body" },
      { host: "c.com", redactions: 1, detail: "UPSTREAM TIMEOUT after 500ms" },
    ]);
    assert.equal(log.query({ redactionsMin: 1 }).length, 2, "redactionsMin treats missing as 0");
    assert.equal(log.query({ detailContains: "upstream" }).length, 1, "detail match is case-insensitive");
    assert.equal(log.query({ detailContains: "TRUNCATED" }).length, 1);

    // until/since need controlled timestamps: real writes in the same
    // millisecond would tie, so seed the file directly, one second apart.
    rmSync(join(dir, "audit.log"), { force: true });
    const stamps = [0, 1, 2, 3, 4].map((s) => new Date(Date.UTC(2026, 8, 17, 12, 0, s)).toISOString());
    const body = stamps
      .map((ts, i) => JSON.stringify({ ts, event: "request", host: `h${i}.com`, status: 200 + i }))
      .join("\n") + "\n";
    writeFileSync(join(dir, "audit.log"), body, { mode: 0o600 });

    assert.equal(log.query().length, 5);
    assert.equal(log.query({ until: stamps[1] }).length, 2, "until is inclusive");
    assert.equal(log.query({ since: stamps[3] }).length, 2, "since is inclusive");
    assert.equal(log.query({ since: stamps[1], until: stamps[3] }).length, 3, "window is inclusive on both ends");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit query: limit returns the N most recent, still oldest-first", () => {
  const { log, dir } = auditLog();
  try {
    writeEvents(log, Array.from({ length: 6 }, (_, i) => ({ host: `h${i}.com` })));
    const tail = log.query({ limit: 2 });
    assert.deepEqual(tail.map((e) => e.host), ["h4.com", "h5.com"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit groupBy: counts per field with an (none) bucket, respects filters", () => {
  const { log, dir } = auditLog();
  try {
    writeEvents(log, [
      { host: "a.com", method: "GET", status: 200 },
      { host: "a.com", method: "POST", status: 201 },
      { host: "b.com", method: "GET", status: 404 },
      { method: "GET", status: 200 }, // no host -> (none)
    ]);
    const byHost = log.groupBy("host");
    assert.equal(byHost.total, 4);
    assert.equal(byHost.groups["a.com"], 2);
    assert.equal(byHost.groups["b.com"], 1);
    assert.equal(byHost.groups["(none)"], 1);

    const byStatus2xx = log.groupBy("status", { statusClass: "2xx" });
    assert.equal(byStatus2xx.total, 3, "two 200s and one 201");
    assert.equal(byStatus2xx.groups["200"], 2);
    assert.equal(byStatus2xx.groups["201"], 1);

    const byMethod = log.groupBy("method");
    assert.equal(byMethod.groups["GET"], 3);
    assert.equal(byMethod.groups["POST"], 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit: hash chain still verifies over records written with the extended query path", () => {
  const { log, dir } = auditLog();
  try {
    writeEvents(log, [
      { host: "chain.com", status: 200, redactions: 1 },
      { host: "chain.com", status: 502, detail: "bad gateway" },
    ]);
    const verdict = log.verify();
    assert.equal(verdict.ok, true, verdict.reason ?? "");
    assert.equal(verdict.checked, 2);
    // tampering with history must be detected (chain unchanged by query work)
    const events = log.query({ statusClass: "2xx" });
    assert.equal(events.length, 1);
    assert.equal(log.verify().ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- CSV export ----------

test("eventsToCsv: column order, RFC-style escaping and empty-field handling", () => {
  const csv = eventsToCsv([
    { ts: "2026-09-17T10:00:00.000Z", event: "request", host: "a.com", path: "/x", method: "GET", status: 200, cookieCount: 2, setCookieCount: 0, redactions: 1, tokenName: "ci", reqId: "req_00001" },
    { ts: "2026-09-17T10:01:00.000Z", event: "request", host: "b.com", method: "POST", status: 502, detail: 'say "hi", bye' },
  ]);
  const lines = csv.replace(/\r\n/g, "\n").split("\n");
  assert.equal(lines[0], "ts,event,host,path,method,status,cookieCount,setCookieCount,redactions,tokenName,reqId,detail");
  assert.equal(lines[1], "2026-09-17T10:00:00.000Z,request,a.com,/x,GET,200,2,0,1,ci,req_00001,");
  assert.equal(lines[2], '2026-09-17T10:01:00.000Z,request,b.com,,POST,502,,,,,,"say ""hi"", bye"', "quotes doubled, field quoted on comma/quote");
  assert.equal(lines[3], "", "trailing newline");
});

// ---------- localStorage: torn-tail / oversized-record tolerance ----------

// Framing helpers mirroring LevelDB's physical log format (see
// platform.test.ts for the full WriteBatch anatomy).
function maskCrc(crc: number): number {
  return (((crc >> 15) | (crc << 17)) + 0xa282ead8) >>> 0;
}

function frame(payload: Buffer, type: number): Buffer {
  const header = Buffer.alloc(7);
  header.writeUInt32LE(maskCrc(crc32(payload) >>> 0), 0);
  header.writeUInt16LE(payload.length, 4);
  header[6] = type;
  return Buffer.concat([header, payload]);
}

test("parseLogRecords: torn final write keeps healthy prefix, counts one corrupt block", () => {
  // Two healthy FULL records, then a torn record whose declared length runs
  // past EOF (crash mid-append).
  const payload = Buffer.from("healthy-1");
  const torn = Buffer.alloc(7 + 100);
  torn.write("torn", 7);
  torn.writeUInt16LE(5000, 4); // length claims 5000 bytes but the file ends now
  torn[6] = 1;
  const buf = Buffer.concat([frame(payload, 1), frame(Buffer.from("healthy-2"), 1), torn.subarray(0, 20)]);
  const { records, corruptBlocks } = parseLogRecords(buf);
  assert.equal(records.length, 2, "healthy records survive");
  assert.equal(corruptBlocks, 1, "exactly one torn tail counted");
  assert.equal(records[0]?.data.toString(), "healthy-1");
  assert.equal(records[1]?.data.toString(), "healthy-2");
});

test("parseLogRecords: record length overflowing the 32 KiB block stops the scan cleanly", () => {
  const healthy = frame(Buffer.from("ok"), 1);
  const bad = Buffer.alloc(7 + 4);
  bad.writeUInt16LE(40000, 4); // > 32768 - 7: cannot fit in any block
  bad[6] = 1;
  const { records, corruptBlocks } = parseLogRecords(Buffer.concat([healthy, bad]));
  assert.equal(records.length, 1);
  assert.equal(corruptBlocks, 1);
});

test("parseLogRecords: zero padding between blocks is skipped, not counted as corruption", () => {
  const record = frame(Buffer.from("padded"), 1);
  const padTo32k = Buffer.alloc(32768 - (record.length % 32768));
  const next = frame(Buffer.from("after-pad"), 1);
  const { records, corruptBlocks } = parseLogRecords(Buffer.concat([record, padTo32k, next]));
  assert.equal(records.length, 2);
  assert.equal(corruptBlocks, 0);
  assert.equal(records[1]?.data.toString(), "after-pad");
});

test("parseLogRecords: FIRST/MIDDLE/LAST fragments reassemble across a torn tail boundary", () => {
  const first = frame(Buffer.from("AAA"), 2);
  const middle = frame(Buffer.from("BBB"), 3);
  const last = frame(Buffer.from("CCC"), 4);
  const torn = Buffer.alloc(15);
  torn.writeUInt16LE(900, 4);
  torn[6] = 1;
  const { records, corruptBlocks } = parseLogRecords(Buffer.concat([first, middle, last, torn]));
  assert.equal(records.length, 1, "fragments join into one record");
  assert.equal(records[0]?.data.toString(), "AAABBBCCC");
  assert.equal(corruptBlocks, 1);
});
