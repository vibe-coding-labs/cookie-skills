import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { workspaceLayout, ensureWorkspace, storageStatus } from "../src/workspace.ts";
import { AuditLog, auditEventsToCsv, auditFilterFromOptions, type AuditEvent } from "../src/audit.ts";
import { eventsToCsv } from "../src/cli.ts";
import { isDuckDbAvailable, DuckAuditStore } from "../src/auditstore.ts";
import { defaultStoreFile, storeFilePath } from "../src/portablestore.ts";
import { defaultSnapshotsFile } from "../src/snapshot.ts";

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "rc-batch13-"));
}

const CLI = join(import.meta.dirname, "..", "src", "cli.ts");

async function runCli(args: string[], home: string): Promise<{ status: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, READ_COOKIES_HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "", err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => { clearTimeout(timer); resolve({ status: code ?? -1, out, err }); });
    child.on("error", () => { clearTimeout(timer); resolve({ status: -1, out, err }); });
  });
}

// ---------- workspace layout ----------

test("workspace: single source of truth for the hidden home directory", () => {
  const root = tempRoot();
  try {
    const layout = workspaceLayout(root);
    assert.equal(layout.root, root);
    assert.equal(layout.auditLog, join(root, "audit.log"));
    assert.equal(layout.policy, join(root, "policy.json"));
    assert.equal(layout.store, join(root, "store.json"));
    assert.equal(layout.snapshots, join(root, "snapshots.json"));
    assert.equal(layout.daemonPid, join(root, "daemon.json"));
    assert.equal(layout.auditDuckdb, join(root, "audit.duckdb"));
    assert.equal(layout.namedStore("ci"), join(root, "store.ci.json"));
    // modules delegate their defaults to the workspace layer
    process.env.READ_COOKIES_HOME = root;
    try {
      assert.equal(defaultStoreFile(), layout.store);
      assert.equal(storeFilePath("ci"), layout.namedStore("ci"));
      assert.equal(defaultSnapshotsFile(), layout.snapshots);
    } finally {
      delete process.env.READ_COOKIES_HOME;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("workspace: ensureWorkspace creates the skeleton with 0700 dirs", () => {
  const root = tempRoot();
  try {
    ensureWorkspace(root);
    for (const dir of [root, join(root, "agents"), join(root, "authorize")]) {
      assert.ok(existsSync(dir), `${dir} exists`);
      assert.equal(statSync(dir).mode & 0o777, 0o700);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("workspace: storageStatus reports files and duckdb state", async () => {
  const root = tempRoot();
  try {
    writeFileSync(join(root, "audit.log"), "{}\n");
    const driver = await isDuckDbAvailable();
    const st = storageStatus(root, driver);
    const audit = st.files.find((f) => f.name === "audit.log");
    assert.equal(audit?.exists, true);
    assert.equal(audit?.bytes, 3);
    assert.equal(st.files.find((f) => f.name === "policy.json")?.exists, false);
    assert.equal(st.duckdb.driverAvailable, driver);
    assert.equal(st.duckdb.fileExists, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------- audit module consolidation ----------

test("audit: CSV export and filter builder live in the audit module", () => {
  const csv = auditEventsToCsv([
    { ts: "2026-09-18T10:00:00.000Z", event: "request", host: "a.com", method: "GET", status: 200 },
  ]);
  assert.ok(csv.startsWith("ts,event,host,path,method,status"));
  assert.ok(csv.includes("2026-09-18T10:00:00.000Z,request,a.com,,GET,200"));
  // cli re-export kept for compatibility
  assert.equal(typeof eventsToCsv, "function");
  assert.equal(eventsToCsv([{ event: "x" }]), auditEventsToCsv([{ event: "x" }]));

  const cls = auditFilterFromOptions({ status: "4xx" });
  assert.equal(cls.statusClass, "4xx");
  const exact = auditFilterFromOptions({ status: "404" });
  assert.equal(exact.statusMin, 404);
  assert.equal(exact.statusMax, 404);
  const plain = auditFilterFromOptions({ host: "a.com", limit: 5, detail: "timeout" });
  assert.equal(plain.host, "a.com");
  assert.equal(plain.limit, 5);
  assert.equal(plain.detailContains, "timeout");
  assert.throws(() => auditFilterFromOptions({ status: "abc" }), Error);
});

test("audit: all() exposes the full trail for the sync layer", () => {
  const root = tempRoot();
  try {
    const log = new AuditLog({ file: join(root, "audit.log"), enabled: true });
    log.write({ event: "a" });
    log.write({ event: "b" });
    log.write({ event: "c" });
    const all = log.all();
    assert.equal(all.length, 3);
    assert.deepEqual(all.map((e) => e.event), ["a", "b", "c"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------- DuckDB analytics store ----------

const DUCK_OK = await isDuckDbAvailable();

test("auditstore: JSONL trail mirrors into DuckDB, idempotently", { skip: !DUCK_OK }, async () => {
  const root = tempRoot();
  try {
    const log = new AuditLog({ file: join(root, "audit.log"), enabled: true });
    log.write({ event: "request", host: "a.com", status: 200 });
    log.write({ event: "request", host: "a.com", status: 502 });
    log.write({ event: "request", host: "b.com", status: 200 });
    const store = await DuckAuditStore.open(join(root, "audit.duckdb"));
    try {
      const first = await store.sync(log.all());
      assert.equal(first.inserted, 3);
      assert.equal(await store.count(), 3);
      // hash is the primary key: re-syncing the same trail inserts nothing new
      await store.sync(log.all());
      assert.equal(await store.count(), 3, "idempotent sync");
      // legacy/hash-less lines are skipped, not stored
      const r = await store.sync([{ event: "legacy" } as AuditEvent]);
      assert.equal(r.skipped, 1);

      // SQL aggregates match the in-memory groupBy over the same trail
      const byHost = await store.aggregate("host");
      assert.deepEqual(byHost, [{ key: "a.com", count: 2 }, { key: "b.com", count: 1 }]);
      const jsonl = log.groupBy("host");
      assert.deepEqual(byHost, Object.entries(jsonl.groups).map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)));

      // raw queries come back JSON-safe (no BigInt leakage)
      const rows = await store.query("SELECT COUNT(*) AS n FROM audit_events");
      assert.equal(typeof (rows[0] as { n: unknown }).n, "number");
      await assert.rejects(() => store.query("DELETE FROM audit_events"), /only SELECT/i);
    } finally {
      store.closeSync();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditstore: aggregate respects since/until filters", { skip: !DUCK_OK }, async () => {
  const root = tempRoot();
  try {
    const store = await DuckAuditStore.open(join(root, "audit.duckdb"));
    try {
      await store.sync([
        { event: "request", host: "a.com", ts: "2026-09-01T00:00:00Z", hash: "k1" },
        { event: "request", host: "a.com", ts: "2026-09-20T00:00:00Z", hash: "k2" },
      ]);
      const windowed = await store.aggregate("host", { since: "2026-09-10T00:00:00Z" });
      assert.deepEqual(windowed, [{ key: "a.com", count: 1 }]);
    } finally {
      store.closeSync();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------- CLI: sync + stats + storage status ----------

test("cli: audit sync then stats runs on the DuckDB copy; storage status lists files", async () => {
  const root = tempRoot();
  try {
    const log = new AuditLog({ file: join(root, "audit.log"), enabled: true });
    log.write({ event: "request", host: "cli-host.com", status: 200 });
    log.write({ event: "check", host: "cli-host.com", status: 200 });

    const sync = await runCli(["audit", "sync"], root);
    assert.equal(sync.status, 0, sync.err);
    assert.ok(sync.out.includes('"stored":2'), sync.out);

    const stats = await runCli(["audit", "stats", "--by", "event"], root);
    assert.equal(stats.status, 0, stats.err);
    const parsed = JSON.parse(stats.out) as { source: string; groups: Array<{ key: string; count: number }> };
    assert.equal(parsed.source, "duckdb");
    assert.ok(parsed.groups.some((g) => g.key === "request"));

    const status = await runCli(["storage", "status"], root);
    assert.equal(status.status, 0, status.err);
    const st = JSON.parse(status.out) as { files: Array<{ name: string; exists: boolean }>; duckdb: { fileExists: boolean } };
    assert.ok(st.files.find((f) => f.name === "audit.duckdb")?.exists);
    assert.equal(st.duckdb.fileExists, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

